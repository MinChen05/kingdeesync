import { ArrowRightOutlined } from '@ant-design/icons';
import { Link } from '@umijs/max';
import React from 'react';
import ErrorForms from '@/components/ErrorForms';
import PageHeader from '@/components/PageHeader';
import QueryState from '@/components/QueryState';
import HealthGrid from './components/HealthGrid';
import HeroStatus from './components/HeroStatus';
import MetricCards from './components/MetricCards';
import RecentRuns from './components/RecentRuns';
import TrendChart from './components/TrendChart';
import WallHeader, { isWallMode } from './components/WallMode';
import { useOverviewData } from './hooks';

const Overview: React.FC = () => {
  const { overview, today, status, sources, trend, topForms, health, recent } =
    useOverviewData();
  const wall = isWallMode();

  const handleSynced = () => {
    today.refresh();
    status.refresh();
  };

  return (
    <div className={`page-stack${wall ? ' wall-page' : ''}`}>
      <PageHeader
        title="系统概览"
        description={
          wall ? undefined : '掌握同步链路状态、数据趋势与需要关注的异常。'
        }
        extra={
          wall ? (
            <WallHeader health={health.data} />
          ) : (
            <div className="overview-header-extra">
              <span className="page-header-badge">实时监测</span>
              <WallHeader health={health.data} />
            </div>
          )
        }
      />
      {/* B8：overview 聚合失败时给出页级错误条+重试，防止各面板假零值
          被误读为「今天还没同步」；数据在场时不渲染 */}
      <QueryState
        isError={overview.isError}
        error={overview.error}
        onRetry={overview.retry}
        isRetrying={overview.retrying}
      >
        {null}
      </QueryState>
      <HeroStatus
        today={today.data}
        status={status.data}
        queryFailed={overview.isError}
        onSynced={handleSynced}
      />
      <MetricCards today={today.data} />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="xl:col-span-2">
          <TrendChart trend={trend.data} loading={trend.loading} />
        </div>
        <ErrorForms
          forms={topForms.data}
          loading={topForms.loading}
          title="近 7 天异常表单"
          extra={
            <Link
              to="/monitor"
              style={{ fontSize: 13, color: 'var(--tk-primary)' }}
              aria-label="查看全部异常"
            >
              <ArrowRightOutlined />
            </Link>
          }
        />
      </div>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <HealthGrid
          health={health.data}
          sources={sources.data}
          loading={health.loading}
        />
        <RecentRuns recent={recent.data} loading={recent.loading} />
      </div>
    </div>
  );
};

export default Overview;
