import { useQuery, useQueryClient } from '@tanstack/react-query';
import React from 'react';
import { useRunInspector } from '@/components/RunInspector';
import type { V1Overview, V1Run } from '@/services/v1';
import { getOverview, listRuns } from '@/services/v1';

/**
 * PULSE 脉冲流（SYNC DECK V3 签名件）：最近 64 次运行拍成竖条，
 * 右新左旧；点击任意 tick 在右侧 Inspector 检视该运行，不跳页。
 *
 * 成本纪律：['v1','overview'] 唯一 3s 轮询方仍是 GlobalSyncIndicator，
 * 本组件 refetchInterval 随同步活跃态自适应——运行中 3s 跟拍，空闲 30s
 * 低频（原因：全站轮询预算不因签名件翻倍）。
 */

export type TickKind = 'success' | 'failed' | 'running' | 'partial' | 'idle';

export interface PulseTick {
  run_id: string;
  kind: TickKind;
  label: string;
}

/** V1Run.status → tick 语义档（原型仅定义 s/f/r 三态，partial 与
 * stopped/queued 为本工程合理外推：黄半高与灰短柱） */
export function tickKindFor(status: string): TickKind {
  switch (status) {
    case 'success':
      return 'success';
    case 'failed':
    case 'failed_abnormal_exit':
      return 'failed';
    case 'running':
    case 'stopping':
      return 'running';
    case 'partial':
      return 'partial';
    default:
      return 'idle';
  }
}

/** started_at 形如 "2026-12-01 14:00:00"，浮签取 "12-01 14:00" */
function shortTime(startedAt?: string): string {
  return (startedAt || '').slice(5, 16);
}

/** 列表（新→旧）→ 渲染序（旧→新，最新贴右缘）+ 浮签文案 */
export function buildTicks(runs: V1Run[]): PulseTick[] {
  return runs
    .slice(0, 64)
    .map((r) => ({
      run_id: r.run_id,
      kind: tickKindFor(r.status),
      label: `${r.sync_type} · ${r.status}${shortTime(r.started_at) ? ` · ${shortTime(r.started_at)}` : ''}`,
    }))
    .reverse();
}

const PulseTicker: React.FC = () => {
  const { open } = useRunInspector();
  const queryClient = useQueryClient();

  const overview = useQuery({
    // 与 GlobalSyncIndicator/TopBarStatus 共享缓存，只消费不建轮询；
    // 活跃态判定不在此读 data——refetchInterval 回调经 queryClient 现读，
    // 避免闭包旧快照（原因：tick 间隔须随最新轮询结果实时切换）
    queryKey: ['v1', 'overview'],
    queryFn: () => getOverview({ skipErrorHandler: true }),
  });

  const pulseReq = useQuery({
    queryKey: ['v1', 'runs', 'pulse'],
    queryFn: () =>
      listRuns({ page: 1, page_size: 64 }, { skipErrorHandler: true }),
    // 运行中 3s 跟拍，空闲 30s（原因见文件头成本纪律）
    refetchInterval: () => {
      const ov = queryClient.getQueryData<V1Overview>(['v1', 'overview']);
      const st = ov?.active_run?.status;
      return st === 'running' || st === 'stopping' ? 3000 : 30000;
    },
  });

  const ticks = buildTicks(pulseReq.data?.data ?? []);
  const today = overview.data?.today;
  const lastSync = (today?.last_sync_time || '').slice(0, 5);

  return (
    <div className="pulse-ticker" role="status" aria-label="最近运行脉冲流">
      <span className="pulse-label">PULSE</span>
      <div className="pulse-track">
        {ticks.length > 0 ? (
          ticks.map((t) => (
            <button
              key={t.run_id}
              type="button"
              className={`pulse-tick pulse-tick--${t.kind}`}
              title={t.label}
              aria-label={`检视运行 ${t.run_id}（${t.kind}）`}
              onClick={() => open(t.run_id)}
            />
          ))
        ) : (
          <span className="pulse-empty">
            {pulseReq.isPending ? '载入脉冲…' : '暂无运行记录'}
          </span>
        )}
      </div>
      <span className="pulse-meta">
        {lastSync ? `上次同步 ${lastSync}` : '今日未运行'} ·{' '}
        {today?.sync_count ?? 0} 次
      </span>
    </div>
  );
};

export default PulseTicker;
