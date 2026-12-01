import React from 'react';
import ErrorForms from '@/components/ErrorForms';
import PageHeader from '@/components/PageHeader';
import QueryState from '@/components/QueryState';
import CoreMetrics from './components/CoreMetrics';
import ErrorLogPanel from './components/ErrorLogPanel';
import HistoryTable from './components/HistoryTable';
import SystemDiagnostics from './components/SystemDiagnostics';
import { useMonitorPage } from './hooks';
import './index.less';

/**
 * 监控分析聚合页（排障决策中心）。
 *
 * 信息架构（按真实排障动线分层）：
 * - 核心指标：先判断"有没有问题"
 * - 同步历史：定位"哪些运行失败"（行点击跳 /runs/:runId 详情；旧「最近异常」
 *   面板职责由其状态筛选 + 详情深链承接，原因：B4 瘦身删无深链的重复列表）
 * - 错误日志：钻取"具体什么原因"（支持 ?form= 联动与重跑入口）
 * - 异常表单 Top3 + 系统诊断：聚合分析与环境状态
 */
const MonitorPage: React.FC = () => {
  const {
    stats,
    statsLoading,
    statsIsError,
    statsError,
    statsRetry,
    statsRetrying,
    topErrors,
    topErrorsLoading,
    diagInfo,
    diagLoading,
    refreshDiag,
  } = useMonitorPage();

  return (
    <div className="page-stack monitor-page">
      <PageHeader
        title="监控分析"
        description="从运行趋势到异常明细，快速定位并处理同步问题"
      />

      {/* B8：统计窗口取数失败给页级错误条+重试，防核心指标假零值误导 */}
      <QueryState
        isError={statsIsError}
        error={statsError}
        onRetry={statsRetry}
        isRetrying={statsRetrying}
      >
        {null}
      </QueryState>
      <CoreMetrics stats={stats} loading={statsLoading} />
      <HistoryTable />
      <ErrorLogPanel />

      <div className="monitor-secondary-grid">
        <ErrorForms
          forms={topErrors}
          loading={topErrorsLoading}
          title="异常表单 Top3"
        />
        <SystemDiagnostics
          info={diagInfo}
          loading={diagLoading}
          onRefresh={refreshDiag}
        />
      </div>
    </div>
  );
};

export default MonitorPage;
