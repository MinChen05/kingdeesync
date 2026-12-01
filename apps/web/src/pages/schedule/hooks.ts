import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { App } from 'antd';
import { useEffect, useRef } from 'react';
import type { V1Schedule } from '@/services/v1';
import {
  batchScheduleAction,
  createRun,
  createSchedule,
  deleteSchedule,
  getSchedulerStatus,
  listSchedules,
  startScheduler,
  stopScheduler,
  updateSchedule,
} from '@/services/v1';
import { errorMessage } from '@/utils/errorMessage';
import { startSyncNotice } from '@/utils/syncError';
import type { ScheduleJob, ScheduleJobSubmit, SchedulerStatus } from './types';
import { parseForms } from './types';

/** useSchedule 返回值类型 */
interface UseScheduleResult {
  status: SchedulerStatus;
  jobs: ScheduleJob[];
  loading: boolean;
  /** 任务列表查询失败态（原因：B8——后端故障此前表现为空表格假象） */
  jobsError: unknown;
  jobsIsError: boolean;
  jobsRetry: () => Promise<unknown>;
  jobsRetrying: boolean;
  refresh: () => Promise<unknown>;
  /** 以下操作均已内置成功/失败 toast（原因：B6 把页面层 5 个同构
   *  try/catch handler 下沉进 hook，index 不再逐操作弹错） */
  startScheduler: () => Promise<unknown>;
  starting: boolean;
  stopScheduler: () => Promise<unknown>;
  stopping: boolean;
  createJob: (data: ScheduleJobSubmit) => Promise<ScheduleJob>;
  creating: boolean;
  updateJob: (id: number, data: ScheduleJobSubmit) => Promise<ScheduleJob>;
  updating: boolean;
  deleteJob: (id: number) => Promise<void>;
  /** 正在删除的任务 id，仅该行按钮转圈（原因：全局标志会让所有行假转圈） */
  deletingId: number | null;
  batchAction: (
    action: 'enable' | 'disable' | 'delete',
    ids: number[],
  ) => Promise<void>;
  batchActioning: boolean;
  /** 立即执行：按任务配置手动发起一轮同步（原因：B6 闭环——此前调度页
   *  只能等计划时间，验证配置改动必须切去同步页） */
  runJobNow: (job: ScheduleJob) => Promise<unknown>;
  /** 正在立即执行的任务 id */
  runningId: number | null;
}

/**
 * 调度页面数据 Hook — v1 版。
 *
 * 所有操作成功后自动失效查询缓存；成功/失败提示统一在此弹出
 * （原因：B6 下沉——页面层曾有 5 个结构相同的 try/catch+toast handler，
 *  且 JobTable 内部还有第二层 catch，弹错责任不清）。
 */
export function useSchedule(): UseScheduleResult {
  const queryClient = useQueryClient();
  const { message } = App.useApp();
  // toast 回调经 ref 转发进 mutation（mutation 闭包只建一次，
  // message 实例稳定但按惯例保持最新引用）
  const messageRef = useRef(message);
  messageRef.current = message;

  // 调度器状态 + 任务列表（v1）
  // 5s 轮询查询跳过全局错误 toast：后端故障时每 5 秒弹一次形成弹窗风暴，
  // 失败现场由 JobTable 的 QueryState 错误态兜底展示（原因：B9 走查实测复现）
  const schedulesReq = useQuery({
    queryKey: ['v1', 'schedules'],
    queryFn: () => listSchedules({ skipErrorHandler: true }),
    refetchInterval: 5000,
  });
  const schedules: V1Schedule[] = schedulesReq.data || [];

  // 调度器真实运行状态
  // （原因：此前 enabled 硬编码 true，停止调度后页面仍显示"运行中"，运维会误判同步在跑；
  //  轮询查询跳过全局错误 toast，后端不可用时不形成弹窗风暴）
  const schedulerStatusReq = useQuery({
    queryKey: ['v1', 'scheduler-status'],
    queryFn: () => getSchedulerStatus({ skipErrorHandler: true }),
    refetchInterval: 10000,
  });

  // 转换为 ScheduleJob 格式
  const jobs: ScheduleJob[] = schedules.map(toScheduleJob);
  const status: SchedulerStatus = {
    enabled: schedulerStatusReq.data?.enabled ?? false,
    jobs,
  };

  const invalidateSchedule = () => {
    queryClient.invalidateQueries({ queryKey: ['v1', 'schedules'] });
    queryClient.invalidateQueries({ queryKey: ['v1', 'scheduler-status'] });
  };

  // 卸载后不再弹残留 toast（原因：mutation 完成可能晚于页面离开）
  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );
  const notify = {
    success: (text: string) => {
      if (mountedRef.current) messageRef.current.success(text);
    },
    info: (text: string) => {
      if (mountedRef.current) messageRef.current.info(text);
    },
    warning: (text: string) => {
      if (mountedRef.current) messageRef.current.warning(text);
    },
    error: (text: string) => {
      if (mountedRef.current) messageRef.current.error(text);
    },
  };

  // 调度页所有写操作的失败均由本 hook 弹错，统一 skipErrorHandler 关闭
  // 全局弹错（原因：2026-12 审阅「谁 catch 谁弹错」，消除同一请求两条 toast）
  const SKIP = { skipErrorHandler: true } as const;

  /** 包一层失败提示：mutation onError 统一走这里 */
  const failWith = (fallback: string) => (err: unknown) => {
    notify.error(errorMessage(err) || fallback);
  };

  // 启动调度
  const startReq = useMutation({
    mutationFn: () => startScheduler(SKIP),
    onSuccess: () => {
      invalidateSchedule();
      notify.success('调度器已启动');
    },
    onError: failWith('启动失败'),
  });

  // 停止调度
  const stopReq = useMutation({
    mutationFn: () => stopScheduler(SKIP),
    onSuccess: () => {
      invalidateSchedule();
      notify.info('调度器已停止');
    },
    onError: failWith('停止失败'),
  });

  // 创建任务
  const createReq = useMutation({
    mutationFn: (data: ScheduleJobSubmit) =>
      createSchedule(
        {
          name: data.name,
          cron_expr: data.cron_expr,
          sync_type: data.sync_type,
          forms: data.forms.length > 0 ? JSON.stringify(data.forms) : '',
          enabled: data.enabled,
        },
        SKIP,
      ),
    onSuccess: () => {
      invalidateSchedule();
      notify.success('任务已创建');
    },
    onError: failWith('创建失败'),
  });

  // 更新任务
  const updateReq = useMutation({
    mutationFn: ({ id, data }: { id: number; data: ScheduleJobSubmit }) =>
      updateSchedule(
        id,
        {
          name: data.name,
          cron_expr: data.cron_expr,
          sync_type: data.sync_type,
          forms: data.forms.length > 0 ? JSON.stringify(data.forms) : '',
          enabled: data.enabled,
        },
        SKIP,
      ),
    onSuccess: () => {
      invalidateSchedule();
      notify.success('任务已更新');
    },
    onError: failWith('更新失败'),
  });

  // 删除任务
  const deleteReq = useMutation({
    mutationFn: (id: number) => deleteSchedule(id, SKIP),
    onSuccess: () => {
      invalidateSchedule();
      notify.success('任务已删除');
    },
    onError: failWith('删除失败'),
  });

  // 批量操作
  const batchSuccessText: Record<string, string> = {
    enable: '已批量启用',
    disable: '已批量禁用',
    delete: '已批量删除',
  };
  const batchReq = useMutation({
    mutationFn: (data: { action: string; ids: number[] }) =>
      batchScheduleAction(data, SKIP),
    onSuccess: (_r, vars) => {
      invalidateSchedule();
      notify.success(batchSuccessText[vars.action] ?? '批量操作完成');
    },
    onError: failWith('批量操作失败'),
  });

  // 立即执行 — 复用手动触发的 409 双语义分流（原因：调度任务本质同一次
  // createRun，排队守卫/已在运行两种拦截的等待方向不同）
  const runReq = useMutation({
    mutationFn: (job: ScheduleJob) => {
      const forms = parseForms(job.forms);
      return createRun(
        {
          sync_type: job.sync_type,
          forms: forms.length > 0 ? forms : undefined,
        },
        SKIP,
      );
    },
    onSuccess: () => {
      notify.success('已发起立即执行');
      // 同步状态由 GlobalSyncIndicator 与概览轮询承接，这里刷新任务
      // 上次执行字段即可
      invalidateSchedule();
    },
    onError: (err) => {
      const notice = startSyncNotice(err);
      if (notice.level === 'warning') notify.warning(notice.text);
      else notify.error(notice.text);
    },
  });

  return {
    status,
    jobs,
    loading: schedulesReq.isPending,
    jobsError: schedulesReq.error,
    jobsIsError: schedulesReq.isError,
    jobsRetry: schedulesReq.refetch,
    jobsRetrying: schedulesReq.isFetching,
    refresh: schedulesReq.refetch,
    startScheduler: startReq.mutateAsync,
    starting: startReq.isPending,
    stopScheduler: stopReq.mutateAsync,
    stopping: stopReq.isPending,
    createJob: async (data: ScheduleJobSubmit) => {
      const v1 = await createReq.mutateAsync(data);
      return toScheduleJob(v1);
    },
    creating: createReq.isPending,
    updateJob: async (id: number, data: ScheduleJobSubmit) => {
      const v1 = await updateReq.mutateAsync({ id, data });
      return toScheduleJob(v1);
    },
    updating: updateReq.isPending,
    deleteJob: async (id: number) => {
      await deleteReq.mutateAsync(id);
    },
    // 行级 loading：只有被操作的那一行的按钮转圈（原因：2026-12 审阅——
    // 全局 deleting 会让所有行按钮集体假转圈）
    deletingId: deleteReq.isPending ? (deleteReq.variables ?? null) : null,
    batchAction: async (
      action: 'enable' | 'disable' | 'delete',
      ids: number[],
    ) => {
      await batchReq.mutateAsync({ action, ids });
    },
    batchActioning: batchReq.isPending,
    runJobNow: (job: ScheduleJob) => runReq.mutateAsync(job),
    runningId: runReq.isPending ? (runReq.variables?.id ?? null) : null,
  };
}

/** V1Schedule → ScheduleJob 转换 */
function toScheduleJob(v1: V1Schedule): ScheduleJob {
  return {
    id: v1.id,
    name: v1.name,
    cron_expr: v1.cron_expr,
    sync_type: v1.sync_type as 'incremental' | 'full',
    forms: v1.forms,
    enabled: v1.enabled,
    created_at: v1.created_at,
    updated_at: v1.updated_at,
    last_run_at: v1.last_run_at,
    next_run_at: v1.next_run_at,
    last_status: v1.last_status,
  };
}
