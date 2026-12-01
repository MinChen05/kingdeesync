import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { V1Schedule } from '@/services/v1';
import {
  batchScheduleAction,
  createSchedule,
  deleteSchedule,
  getSchedulerStatus,
  listSchedules,
  startScheduler,
  stopScheduler,
  updateSchedule,
} from '@/services/v1';
import type { ScheduleJob, ScheduleJobSubmit, SchedulerStatus } from './types';

/** useSchedule 返回值类型 */
interface UseScheduleResult {
  status: SchedulerStatus;
  jobs: ScheduleJob[];
  loading: boolean;
  refresh: () => Promise<unknown>;
  startScheduler: () => Promise<unknown>;
  starting: boolean;
  stopScheduler: () => Promise<unknown>;
  stopping: boolean;
  createJob: (data: ScheduleJobSubmit) => Promise<ScheduleJob>;
  creating: boolean;
  updateJob: (id: number, data: ScheduleJobSubmit) => Promise<ScheduleJob>;
  updating: boolean;
  deleteJob: (id: number) => Promise<void>;
  /** 正在删除的任务 id（仅该行按钮转圈） */
  deletingId: number | null;
  batchAction: (action: string, ids: number[]) => Promise<void>;
  batchActioning: boolean;
}

/**
 * 调度页面数据 Hook — v1 版。
 *
 * 使用 v1 API 管理调度任务，所有操作成功后自动失效查询缓存。
 */
export function useSchedule(): UseScheduleResult {
  const queryClient = useQueryClient();

  // 调度器状态 + 任务列表（v1）
  const schedulesReq = useQuery({
    queryKey: ['v1', 'schedules'],
    queryFn: listSchedules,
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

  // 调度页所有写操作的失败均由页面层 catch 弹错（schedule/index.tsx），
  // 统一 skipErrorHandler 关闭全局弹错（原因：2026-12 审阅「谁 catch 谁弹错」，
  // 消除同一请求两条 toast 与文案不一致）
  const SKIP = { skipErrorHandler: true } as const;

  // 启动调度
  const startReq = useMutation({
    mutationFn: () => startScheduler(SKIP),
    onSuccess: invalidateSchedule,
  });

  // 停止调度
  const stopReq = useMutation({
    mutationFn: () => stopScheduler(SKIP),
    onSuccess: invalidateSchedule,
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
    onSuccess: invalidateSchedule,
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
    onSuccess: invalidateSchedule,
  });

  // 删除任务
  const deleteReq = useMutation({
    mutationFn: (id: number) => deleteSchedule(id, SKIP),
    onSuccess: invalidateSchedule,
  });

  // 批量操作
  const batchReq = useMutation({
    mutationFn: (data: { action: string; ids: number[] }) =>
      batchScheduleAction(data, SKIP),
    onSuccess: invalidateSchedule,
  });

  return {
    status,
    jobs,
    loading: schedulesReq.isPending,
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
    batchAction: async (action: string, ids: number[]) => {
      await batchReq.mutateAsync({ action, ids });
    },
    batchActioning: batchReq.isPending,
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
