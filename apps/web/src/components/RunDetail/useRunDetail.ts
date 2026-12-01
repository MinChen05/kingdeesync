import { useMutation, useQuery } from '@tanstack/react-query';
import { App } from 'antd';
import type { RunDetail } from '@/pages/monitor/types';
import { getRun, retryFailedForms } from '@/services/v1';
import { grantQueueMessage, isGrantQueueBusyError } from '@/utils/syncError';

/** 状态 → 标题发光点颜色 */
export const STATUS_DOT_COLOR: Record<string, string> = {
  success: 'var(--tk-success)',
  partial: 'var(--tk-warning)',
  failed: 'var(--tk-error)',
  failed_abnormal_exit: 'var(--tk-error)',
  running: 'var(--tk-primary)',
};

/** V1Run → RunDetail 兼容转换 */
export function toRunDetail(v1: import('@/services/v1').V1Run): RunDetail {
  return {
    id: 0,
    run_id: v1.run_id,
    task_name: v1.sync_type,
    sync_type: v1.sync_type,
    status: v1.status as import('@/services/generated-api').SyncStatus,
    start_time: v1.started_at || '',
    end_time: v1.finished_at || '',
    duration_seconds: v1.duration_seconds,
    total_records: v1.total_records,
    success_records: v1.success_records,
    failed_records: v1.failed_records,
    form_count: v1.form_count,
    success_forms: v1.success_forms,
    failed_forms: v1.failed_forms,
    error_message: v1.error_message,
    forms: (v1.forms ?? []).map((f) => ({
      run_id: v1.run_id,
      form_name: f.form_name,
      status: f.status as import('@/services/generated-api').SyncStatus,
      total_records: f.total_records,
      inserted: f.inserted,
      updated: f.updated,
      deleted: f.deleted,
      failed: f.failed,
      skipped: f.skipped,
      duration_seconds: f.duration_seconds,
      error_message: f.error_message,
    })),
    errors: (v1.errors ?? []).map((e) => ({
      run_id: v1.run_id,
      form_name: e.form_name,
      level: e.level,
      message: e.message,
      detail: e.detail || '',
      created_at: e.created_at,
    })),
  };
}

/**
 * 运行详情取数 + 重试失败表单 mutation 的共享逻辑。
 *
 * 路由页（/runs/:runId）与全局 Inspector 双入口共用（原因：C2 架构决策
 * 「内容共组件，双入口」——数据链路与重试语义只维护一份）。
 */
export function useRunDetail(runId: string | undefined) {
  const { message } = App.useApp();

  const detailReq = useQuery({
    // queryKey 与 HistoryTable/概览钻取保持 ['v1','run',runId]（原因：缓存衔接，
    // 列表跳详情不重复请求）
    queryKey: ['v1', 'run', runId],
    queryFn: () => getRun(runId as string),
    enabled: !!runId,
  });
  const detail: RunDetail | undefined = detailReq.data
    ? toRunDetail(detailReq.data)
    : undefined;

  // 重试失败表单（skipErrorHandler：onError 已按 409 双语义分流弹错，
  // 全局再弹会两条文案同屏，原因：2026-12 审阅「谁 catch 谁弹错」收敛）
  const retryReq = useMutation({
    mutationFn: (id: string) =>
      retryFailedForms(id, { skipErrorHandler: true }),
    onSuccess: () => {
      message.success('已开始重试失败表单');
      detailReq.refetch();
    },
    onError: (err) => {
      // 重试与手动触发同走排队守卫，授予排队期间返回 409 TARGET_DB_GRANT_QUEUE_BUSY，
      // 与"已有任务在跑"等待方向不同（原因：文案失实会把排障引向错误一侧）
      if (isGrantQueueBusyError(err)) {
        message.warning(
          grantQueueMessage(err, '目标库内存授予排队拥堵，重试已拦截'),
        );
        return;
      }
      message.error('重试失败，请检查是否有同步任务正在运行');
    },
  });

  const hasFailedForms = !!detail && detail.failed_forms > 0;
  const canRetry =
    hasFailedForms &&
    !['running'].includes(detail?.status ?? '') &&
    !retryReq.isPending;

  const dotColor = detail
    ? STATUS_DOT_COLOR[detail.status] || 'var(--tk-text)'
    : 'var(--tk-primary)';

  return { detailReq, detail, dotColor, retryReq, hasFailedForms, canRetry };
}
