import { Link } from '@umijs/max';
import React from 'react';
import { formatDuration } from '@/utils/format';
import type { TodayStats } from '../hooks';

interface MetricCardsProps {
  today: TodayStats;
}

/**
 * 数字塔（SYNC DECK Bento c4 列）：label + mono 大字 + 较昨日涨跌角标，
 * 替代旧 4 卡横排（原因：原型 stats 塔与 hero 并排形成 8+4 分栏，
 * mono 数字塔是 V3 签名视觉；旧卡片栅格在 Bento 下无位置）。
 */

function compareRate(current?: number, previous?: number): number | null {
  if (current == null || previous == null || previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

const StatRow: React.FC<{
  label: string;
  value: React.ReactNode;
  unit?: string;
  /** 涨跌百分比；null 不展示角标 */
  change?: number | null;
  /** 涨是否为好事（成功率涨=好；运行次数涨跌中性按好事着色会误导，中性不传向） */
  upIsGood?: boolean;
  valueColor?: string;
  extra?: React.ReactNode;
}> = ({ label, value, unit, change, upIsGood = true, valueColor, extra }) => {
  const isUp = (change ?? 0) >= 0;
  const isGood = change == null ? true : upIsGood === isUp;
  return (
    <div className="overview-stat">
      <span className="overview-stat-label">{label}</span>
      <span
        className="overview-stat-value"
        style={valueColor ? { color: valueColor } : undefined}
      >
        {value}
        {unit && <i>{unit}</i>}
      </span>
      {change != null && (
        <span
          className={`overview-stat-delta ${isGood ? 'is-good' : 'is-bad'}`}
        >
          {isUp ? '↑' : '↓'}
          {Math.abs(change).toFixed(0)}%
        </span>
      )}
      {extra}
    </div>
  );
};

const MetricCards: React.FC<MetricCardsProps> = ({ today }) => {
  const syncCount = today.sync_count || 0;
  const successRate =
    today.success_rate != null ? Number(today.success_rate.toFixed(1)) : 0;
  const failCount = today.fail_count || 0;

  return (
    <div className="overview-stats">
      <StatRow
        label="同步成功率"
        value={successRate}
        unit="%"
        change={compareRate(successRate, today.yesterday_success_rate)}
      />
      <StatRow
        label="今日运行"
        value={syncCount}
        change={compareRate(syncCount, today.yesterday_sync_count)}
      />
      <StatRow label="平均耗时" value={formatDuration(today.avg_duration)} />
      <StatRow
        label="失败运行"
        value={failCount}
        valueColor={failCount > 0 ? 'var(--tk-error)' : undefined}
        extra={
          failCount > 0 ? (
            <Link className="overview-stat-link" to="/runs">
              查看 →
            </Link>
          ) : undefined
        }
      />
    </div>
  );
};

export default MetricCards;
