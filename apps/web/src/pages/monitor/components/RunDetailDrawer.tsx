import { RedoOutlined } from '@ant-design/icons';
import { useMutation, useQuery } from '@tanstack/react-query';
import { App, Button, Drawer, Empty, Typography } from 'antd';
import React from 'react';
import type { V1Run } from '@/services/v1';
import { getRun, retryFailedForms } from '@/services/v1';
import { grantQueueMessage, isGrantQueueBusyError } from '@/utils/syncError';
import type { RunDetail } from '../types';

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

import { FormDetailTable } from './FormDetailTable';
import { RunErrorList } from './RunErrorList';
import { RunSummary } from './RunSummary';
import { RunTimeline } from './RunTimeline';

const { Text } = Typography;

/** 状态 → 标题发光点颜色 */
const STATUS_DOT_COLOR: Record<string, string> = {
  success: 'var(--tk-success)',
  partial: 'var(--tk-warning)',
  failed: 'var(--tk-error)',
  failed_abnormal_exit: 'var(--tk-error)',
  running: 'var(--tk-primary)',
};

interface RunDetailDrawerProps {
  runId: string | null;
  onClose: () => void;
}

/**
 * 运行详情抽屉：单次同步运行的完整钻取视图。
 */
const RunDetailDrawer: React.FC<RunDetailDrawerProps> = ({
  runId,
  onClose,
}) => {
  const { message } = App.useApp();
  const detailReq = useQuery({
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
    mutationFn: (runId: string) =>
      retryFailedForms(runId, { skipErrorHandler: true }),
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
    <Drawer
      title={
        <span className="monitor-drawer-title">
          <span
            className="monitor-status-dot"
            style={{ backgroundColor: dotColor }}
            aria-hidden="true"
          />
          <span>运行详情</span>
          {detail && <Text code>{detail.run_id}</Text>}
        </span>
      }
      extra={
        hasFailedForms && (
          <Button
            type="primary"
            size="small"
            icon={<RedoOutlined />}
            disabled={!canRetry}
            loading={retryReq.isPending}
            onClick={() => retryReq.mutate(detail.run_id)}
            aria-label={`重试 ${detail.failed_forms} 个失败表单`}
          >
            重试失败表单 ({detail.failed_forms})
          </Button>
        )
      }
      className="monitor-run-drawer"
      size="large"
      open={!!runId}
      onClose={onClose}
      loading={loading}
      styles={{ body: { paddingTop: 20 } }}
    >
      {detail ? (
        <div className="monitor-drawer-content">
          <RunSummary detail={detail} />
          <FormDetailTable forms={detail.forms || []} />
          <RunTimeline runId={detail.run_id} />
          <RunErrorList errors={detail.errors || []} />
        </div>
      ) : (
        !loading && (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="未找到运行详情"
          />
        )
      )}
    </Drawer>
  );
};

export default RunDetailDrawer;
