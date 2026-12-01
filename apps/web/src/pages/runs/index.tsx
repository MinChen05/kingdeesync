import React from 'react';
import PageHeader from '@/components/PageHeader';
// 复用 monitor 域的 HistoryTable（原因：B2 先立 runs 一级域深链，
// 列定义/筛选/分页不重复实现；B4 monitor 瘦身时 HistoryTable 正式迁至此处）
import HistoryTable from '../monitor/components/HistoryTable';

/**
 * 运行记录列表页（一级域）。
 *
 * 行点击跳 /runs/:runId 路由详情（原因：替代原 Drawer 无深链方案，
 * 概览「最近运行」与脉冲流均可直达同一路由）。
 */
const RunsPage: React.FC = () => (
  <div className="page-stack">
    <PageHeader
      title="运行记录"
      description="全部同步运行历史：状态、成功率、记录数与耗时，点击任意行查看完整详情"
    />
    <HistoryTable />
  </div>
);

export default RunsPage;
