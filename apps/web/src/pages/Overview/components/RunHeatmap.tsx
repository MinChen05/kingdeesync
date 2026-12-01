import { useQuery } from '@tanstack/react-query';
import React from 'react';
import Panel from '@/components/Panel';
import QueryState from '@/components/QueryState';
import type { V1DailyStat } from '@/services/v1';
import { getDailyStats } from '@/services/v1';

/**
 * 30 天运行热图（SYNC DECK V3 Bento 签名件）：15×2 网格，左旧右新；
 * 绿阶表运行量，含失败日红格描边，末格为今日。
 *
 * 独立 60s 低频查询（原因：热图粒度是「天」，3s 轮询毫无意义，
 * 遵守「overview 唯一 3s 轮询方」的全站成本纪律）。
 */

/** 分档 0-4：0 无运行；其余按占峰值比例四段切（与原型五档绿阶对应） */
export function heatLevel(count: number, max: number): number {
  if (count <= 0) return 0;
  const ratio = max > 0 ? count / max : 1;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

/** 浮签：MM-DD · n 次 · 含 f 次失败（今天/昨天用文字替代日期更友好） */
export function heatTooltip(
  stat: V1DailyStat,
  index: number,
  total: number,
): string {
  const fromEnd = total - 1 - index;
  const dayLabel =
    fromEnd === 0 ? '今天' : fromEnd === 1 ? '昨天' : stat.date.slice(5);
  const parts = [`${dayLabel} · ${stat.sync_count} 次`];
  if (stat.records > 0) parts.push(`${stat.records.toLocaleString()} 条记录`);
  if (stat.failed_count > 0) parts.push(`含 ${stat.failed_count} 次失败`);
  return parts.join(' · ');
}

const RunHeatmap: React.FC = () => {
  const req = useQuery({
    queryKey: ['v1', 'stats', 'daily'],
    queryFn: () => getDailyStats(30, { skipErrorHandler: true }),
    refetchInterval: 60_000,
  });
  const days = req.data ?? [];
  const max = days.reduce((m, d) => Math.max(m, d.sync_count), 0);

  return (
    <Panel
      title="30 天运行热图"
      loading={(req.isPending || req.isFetching) && !req.isError}
      extra={<span className="heat-aux">深绿=运行量 · 红=有失败</span>}
    >
      <QueryState
        isError={req.isError}
        error={req.error}
        onRetry={() => req.refetch()}
        isRetrying={req.isFetching}
        skeletonRows={3}
      >
        {days.length > 0 ? (
          <div className="heat-wrap">
            <div
              className="heat-grid"
              role="img"
              aria-label={`近 30 天运行热图，峰值每日 ${max} 次`}
            >
              {days.map((d, i) => {
                const level = heatLevel(d.sync_count, max);
                const isErr = d.failed_count > 0;
                const isNow = i === days.length - 1;
                return (
                  <span
                    key={d.date}
                    className={`heat-cell heat-cell--l${level}${isErr ? ' heat-cell--err' : ''}${isNow ? ' heat-cell--now' : ''}`}
                    title={heatTooltip(d, i, days.length)}
                  />
                );
              })}
            </div>
            <div className="heat-legend">
              少
              {[0, 1, 2, 3, 4].map((l) => (
                <i key={l} className={`heat-cell--l${l}`} aria-hidden="true" />
              ))}
              多
            </div>
          </div>
        ) : (
          <div className="heat-empty">暂无运行数据</div>
        )}
      </QueryState>
    </Panel>
  );
};

export default RunHeatmap;
