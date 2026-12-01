import { useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import type { V1Form, V1Run, V1RunEvent } from '@/services/v1';
import {
  ApiProblemError,
  createRun,
  getSyncStatus,
  listForms,
  listRunEvents,
  listRuns,
  stopSync,
} from '@/services/v1';
import type { SyncStatusInfo } from './types';

/**
 * Sync 页面数据 Hook — 全量 v1 版。
 *
 * 表单列表、运行历史、启动（createRun）、状态轮询（GET /api/v1/sync/status）、
 * 停止（POST /api/v1/sync/stop）与日志（运行事件）均走 services/v1，
 * 旧 services/api.ts 已随之删除（原因：2026-12 B5 收口双轨请求层）。
 *
 * 启动同步后保存 run_id，后续轮询状态和日志都绑定该 run_id。
 */
export function useSyncPage() {
  const [activeRunId, setActiveRunId] = useState<string>('');

  // 表单列表（v1）
  const formsReq = useQuery({
    queryKey: ['v1', 'forms'],
    queryFn: listForms,
  });
  const forms: V1Form[] = formsReq.data ?? [];

  // 同步状态（恒轮询 3s）— v1 getSyncStatus。
  // 不传 run_id：后端在无 run_id 时回落当前活动 run（activeTask / CurrentRunID）。
  // 此前 enabled 绑定 activeRunId 导致刷新页面后永不发起查询，接管逻辑失效（原因：修复页面接管）
  const statusReq = useQuery({
    queryKey: ['sync', 'status'],
    queryFn: async () => {
      try {
        // 后台轮询跳过全局错误 toast（原因：后端不可用时 3s 一次会形成 toast 风暴）
        return await getSyncStatus(undefined, { skipErrorHandler: true });
      } catch (err) {
        // 404 = 当前没有活动任务，视为空闲而非错误（原因：后端无活动 run 返回
        // 404 Problem，v1 层归一化为 ApiProblemError）
        if (err instanceof ApiProblemError && err.status === 404) {
          return undefined;
        }
        throw err;
      }
    },
    refetchInterval: 3000,
  });
  // v1Request 已解信封，data 即状态对象本体（旧代码的 .data.data 双层解包已不适用）
  const rawStatus = statusReq.data;

  // 进入页面或任务被他端启动时，自动接管当前活动 run 的 run_id（日志查询依赖它）
  useEffect(() => {
    if (!activeRunId && rawStatus?.run_id) {
      setActiveRunId(rawStatus.run_id);
    }
  }, [activeRunId, rawStatus?.run_id]);

  const status: SyncStatusInfo = {
    run_id: rawStatus?.run_id || '',
    status: (rawStatus?.status || 'idle') as SyncStatusInfo['status'],
    message: rawStatus?.message || '',
    progress: rawStatus?.progress ?? 0,
    current_form: rawStatus?.current_form || '',
    elapsed_seconds: rawStatus?.elapsed_seconds ?? 0,
    form_stats: rawStatus?.form_stats || [],
  };

  // 日志（同步中轮询 2s，否则 10s）— v1 运行事件
  const logsReq = useQuery({
    queryKey: ['v1', 'run', 'events', activeRunId],
    // 后台轮询跳过全局错误 toast（原因：同上，2s 一次最严重）
    queryFn: () => listRunEvents(activeRunId, { skipErrorHandler: true }),
    enabled: Boolean(activeRunId),
    refetchInterval: status.status === 'running' ? 2000 : 10000,
  });
  const logs: V1RunEvent[] = logsReq.data || [];

  // 上次同步结果（v1）
  const lastRunReq = useQuery({
    queryKey: ['v1', 'runs', 'last'],
    queryFn: () => listRuns({ page_size: 1 }),
  });
  const lastRun: V1Run | undefined = lastRunReq.data?.data[0];

  // 启动同步 — v1 createRun，成功后保存 run_id
  // skipErrorHandler：调用方（sync/index）自行按 409 双语义分流弹错，全局再弹
  // 会出现两条冲突文案同屏（原因：2026-12 审阅「谁 catch 谁弹错」收敛）
  const startMutation = useMutation({
    mutationFn: (params: { forms?: string[]; sync_type: string }) =>
      createRun(params, { skipErrorHandler: true }),
  });
  const doStartSync = useCallback(
    async (params: { forms?: string[]; sync_type: string }) => {
      const run = await startMutation.mutateAsync(params);
      if (run.run_id) {
        setActiveRunId(run.run_id);
      }
      return run;
    },
    [startMutation],
  );

  // 停止同步 — v1 stopSync
  const doStopSync = useCallback(async (runId: string) => {
    // skipErrorHandler：调用方自行弹错，避免双重 toast（原因：同上）
    await stopSync(runId, { skipErrorHandler: true });
    setActiveRunId('');
  }, []);

  return {
    forms,
    formsLoading: formsReq.isPending,
    // B8：表单列表失败态（否则同步范围面板永久转圈/空分类）
    formsIsError: formsReq.isError,
    formsError: formsReq.error,
    formsRetry: formsReq.refetch,
    formsRetrying: formsReq.isFetching,
    status,
    logs,
    logsLoading: logsReq.isPending,
    lastRun,
    lastRunLoading: lastRunReq.isPending,
    startSync: doStartSync,
    stopSync: doStopSync,
    starting: startMutation.isPending,
    refreshLogs: logsReq.refetch,
  };
}
