import { RedoOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import React from 'react';
import type { RunDetail } from '@/pages/monitor/types';
import '@/pages/monitor/index.less';
// 复用 monitor 域的钻取子组件与样式（原因：这些组件无 monitor 专有依赖；
// 路由页与 Inspector 双入口共用，目录归位留待 monitor 域整体瘦身）
import { FormDetailTable } from '@/pages/monitor/components/FormDetailTable';
import { RunErrorList } from '@/pages/monitor/components/RunErrorList';
import { RunSummary } from '@/pages/monitor/components/RunSummary';
import { RunTimeline } from '@/pages/monitor/components/RunTimeline';

/** 钻取内容体：摘要、表单明细、事件时间线、错误列表（无状态壳，纯渲染）。
 *  compact=Inspector 窄面板形态（原因：Drawer 固定 400px 时视口 media query
 *  不会触发，KPI 五列截断、明细表横向滚动，须由调用方显式声明容器宽度档） */
export const RunDetailContent: React.FC<{
  detail: RunDetail;
  compact?: boolean;
}> = ({ detail, compact }) => (
  <div className="monitor-drawer-content">
    <RunSummary detail={detail} compact={compact} />
    <FormDetailTable forms={detail.forms || []} compact={compact} />
    <RunTimeline runId={detail.run_id} />
    <RunErrorList errors={detail.errors || []} />
  </div>
);

interface RetryFormsButtonProps {
  detail: RunDetail;
  canRetry: boolean;
  retrying: boolean;
  onRetry: () => void;
}

/** 「重试失败表单」按钮：路由页页头与 Inspector 头部共用（原因：语义一致，
 *  避免两处各写一份 disabled/loading 判定） */
export const RetryFormsButton: React.FC<RetryFormsButtonProps> = ({
  detail,
  canRetry,
  retrying,
  onRetry,
}) =>
  detail.failed_forms > 0 ? (
    <Button
      type="primary"
      icon={<RedoOutlined />}
      disabled={!canRetry}
      loading={retrying}
      onClick={onRetry}
      aria-label={`重试 ${detail.failed_forms} 个失败表单`}
    >
      重试失败表单 ({detail.failed_forms})
    </Button>
  ) : null;
