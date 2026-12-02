import { ArrowRightOutlined } from '@ant-design/icons';
import { Link } from '@umijs/max';
import React from 'react';
import ErrorForms from '@/components/ErrorForms';
import PageHeader from '@/components/PageHeader';
import PulseTicker from '@/components/PulseTicker';
import QueryState from '@/components/QueryState';
import HealthGrid from './components/HealthGrid';
import HeroStatus from './components/HeroStatus';
import MetricCards from './components/MetricCards';
import RecentRuns from './components/RecentRuns';
import RunHeatmap from './components/RunHeatmap';
import WallDeck from './components/WallDeck';
import WallHeader, { isWallMode } from './components/WallMode';
import { useOverviewData } from './hooks';

const Overview: React.FC = () => {
  const { overview, today, status, sources, topForms, health, recent } =
    useOverviewData();

  // 投屏态换专用大屏（原型 scr-wall：时钟/大脉冲带/巨型 KPI/信息带），
  // 不再渲染 Bento——观看距离下列表面板文字不可读（原因：C5 大屏定稿）
  if (isWallMode()) {
    return <WallDeck today={today.data} health={health.data} />;
  }

  const handleSynced = () => {
    today.refresh();
    status.refresh();
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="系统概览"
        description="掌握同步链路状态、数据趋势与需要关注的异常。"
        extra={
          <div className="overview-header-extra">
            <span className="page-header-badge">实时监测</span>
            <WallHeader />
          </div>
        }
      />
      {/* V3 签名件：PULSE 顶部节奏带（零 props，自管理轮询与 RunInspector
          联动；页面本身不再为此增开请求——overview 唯一 3s 轮询方不变） */}
      <PulseTicker />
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
      {/* V3 Bento 12 列（原型 scr-home）：hero c8 + 数字塔 c4 /
          热图 c8 + 异常榜 c4 / 最近运行 c8 + 服务健康 c4。
          TrendChart（7 天折线）撤位——30 天热图信息密度更高且是定稿
          签名件（原因：@ant-design/plots 仍由 monitor 使用，依赖保留） */}
      <div className="overview-bento">
        <div className="bento-c8">
          <HeroStatus
            today={today.data}
            status={status.data}
            queryFailed={overview.isError}
            onSynced={handleSynced}
          />
        </div>
        <div className="bento-c4">
          <MetricCards today={today.data} />
        </div>
        <div className="bento-c8">
          <RunHeatmap />
        </div>
        <div className="bento-c4">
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
        <div className="bento-c8">
          <RecentRuns recent={recent.data} loading={recent.loading} />
        </div>
        <div className="bento-c4">
          <HealthGrid
            health={health.data}
            sources={sources.data}
            loading={health.loading}
          />
        </div>
      </div>
    </div>
  );
};

export default Overview;
