import { RedoOutlined, RollbackOutlined } from '@ant-design/icons';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from '@umijs/max';
import { App, Button, Typography } from 'antd';
import React from 'react';
import PageHeader from '@/components/PageHeader';
import QueryState from '@/components/QueryState';
import type { V1Run } from '@/services/v1';
import { getRun, retryFailedForms } from '@/services/v1';
import { grantQueueMessage, isGrantQueueBusyError } from '@/utils/syncError';

// 复用 monitor 域的钻取子组件与样式（原因：这些组件无 monitor 专有依赖，
// B2 先把排障深链立起来，B4 monitor 瘦身时再评估目录归位）
import { FormDetailTable } from '../monitor/components/FormDetailTable';
import { RunErrorList } from '../monitor/components/RunErrorList';
import { RunSummary } from '../monitor/components/RunSummary';
import { RunTimeline } from '../monitor/components/RunTimeline';
import type { RunDetail } from '../monitor/types';
import '../monitor/index.less';

const { Text } = Typography;

/** 状态 → 标题发光点颜色 */
const STATUS_DOT_COLOR: Record<string, string> = {
  success: 'var(--tk-success)',
  partial: 'var(--tk-warning)',
  failed: 'var(--tk-error)',
  failed_abnormal_exit: 'var(--tk-error)',
  running: 'var(--tk-primary)',
};

/** V1Run → RunDetail 兼容转换 */
function toRunDetail(v1: V1Run): RunDetail {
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
 * 运行详情路由页（/runs/:runId）。
 *
 * 由 RunDetailDrawer 升级而来（原因：抽屉无深链、概览跳转丢 run_id，
 * 排障主链「发现失败 → 定位运行 → 一键重试」在“定位”一环断裂；
 * 路由页可收藏、可前进后退、可从任意页直达）。
 */
const RunDetailPage: React.FC = () => {
  const { runId } = useParams<{ runId: string }>();
  const navigate = useNavigate();
  const { message } = App.useApp();

  const detailReq = useQuery({
    // queryKey 与 HistoryTable/概览钻取保持 ['v1','run',runId]（原因：缓存衔接，
    // 列表跳详情不重复请求）
    queryKey: ['v1', 'run', runId],
    queryFn: () => getRun(runId as string),
    enabled: !!runId,
  });
  const loading = detailReq.isPending;
  const detail: RunDetail | undefined = detailReq.data
    ? toRunDetail(detailReq.data)
    : undefined;
  const dotColor = detail
    ? STATUS_DOT_COLOR[detail.status] || 'var(--tk-text)'
    : 'var(--tk-primary)';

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

  const hasFailedForms = detail && detail.failed_forms > 0;
  const canRetry =
    hasFailedForms &&
    !['running'].includes(detail.status) &&
    !retryReq.isPending;

  return (
    <div className="page-stack monitor-page">
      <PageHeader
        title={
          <span className="monitor-drawer-title">
            <span
              className="monitor-status-dot"
              style={{ backgroundColor: dotColor }}
              aria-hidden="true"
            />
            <span>运行详情</span>
            {runId && <Text code>{runId}</Text>}
          </span>
        }
        description="单次同步运行的完整钻取视图：摘要、表单明细、事件时间线与错误列表"
        extra={
          <>
            {hasFailedForms && detail && (
              <Button
                type="primary"
                icon={<RedoOutlined />}
                disabled={!canRetry}
                loading={retryReq.isPending}
                onClick={() => retryReq.mutate(detail.run_id)}
                aria-label={`重试 ${detail.failed_forms} 个失败表单`}
              >
                重试失败表单 ({detail.failed_forms})
              </Button>
            )}
            <Button
              icon={<RollbackOutlined />}
              onClick={() => navigate('/runs')}
            >
              返回运行记录
            </Button>
          </>
        }
      />
      {/* B8：QueryState 收口三态——此前取数失败与「未找到」都落 Empty，
          后端故障被伪装成无数据（原因：error 优先于 empty 的判定统一收口） */}
      <QueryState
        isPending={loading}
        isError={detailReq.isError}
        error={detailReq.error}
        onRetry={() => detailReq.refetch()}
        isRetrying={detailReq.isFetching}
        isEmpty={!detail}
        emptyText="未找到运行详情"
        skeletonRows={6}
      >
        {/* children 会被 eager 求值，undefined 时传 null 保类型收窄
            （QueryState 的 isEmpty/isPending 分支本就保证 ready 才有 detail） */}
        {detail && (
          <div className="monitor-drawer-content">
            <RunSummary detail={detail} />
            <FormDetailTable forms={detail.forms || []} />
            <RunTimeline runId={detail.run_id} />
            <RunErrorList errors={detail.errors || []} />
          </div>
        )}
      </QueryState>
    </div>
  );
};

export default RunDetailPage;
