import { useQuery } from '@tanstack/react-query';
import React from 'react';
import { getOverview } from '@/services/v1';

/** 秒 → 2'21" 风格的紧凑耗时（原型数字塔同款记法） */
export function fmtElapsedCompact(seconds?: number): string {
  if (seconds == null || seconds < 0) return '';
  const s = Math.round(seconds);
  if (s < 60) return `${s}"`;
  return `${Math.floor(s / 60)}'${String(s % 60).padStart(2, '0')}"`;
}

/**
 * 顶栏状态胶囊（SYNC DECK V3）——空闲绿点「空闲 · 上次同步 12:30」，
 * 运行中切蓝闪「同步中 · 已运行 2'21"」。
 *
 * 只消费 ['v1','overview'] 共享缓存，不设 refetchInterval
 * （原因：全站 overview 唯一轮询方是 GlobalSyncIndicator，3s 一拍，
 * 本组件挂载于顶栏随 layout 恒在，重复建轮询会翻倍后端压力）。
 */
const TopBarStatus: React.FC = () => {
  const { data } = useQuery({
    queryKey: ['v1', 'overview'],
    queryFn: () => getOverview({ skipErrorHandler: true }),
  });

  const active = data?.active_run;
  const running = active?.status === 'running' || active?.status === 'stopping';
  // last_sync_time 形如 "12:30:00"，胶囊只展示到分
  const lastSync = (data?.today?.last_sync_time || '').slice(0, 5);

  const text = running
    ? `同步中 · 已运行 ${fmtElapsedCompact(active?.duration_seconds) || '…'}`
    : lastSync
      ? `空闲 · 上次同步 ${lastSync}`
      : '空闲';

  return (
    <div
      className={`deck-status${running ? ' deck-status--running' : ''}`}
      role="status"
      aria-live="polite"
    >
      <i className="deck-status-dot" aria-hidden="true" />
      <span className="deck-status-text">{text}</span>
    </div>
  );
};

export default TopBarStatus;
