import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useEffect, useState } from 'react';
import { buildTicks } from '@/components/PulseTicker';
import { useRunInspector } from '@/components/RunInspector';
import type { V1Overview } from '@/services/v1';
import { getOverview, listRuns } from '@/services/v1';
import type { HealthStatus, TodayStats } from '../hooks';
import { goWall, OVERALL_LABEL, overallOf } from './WallMode';

/**
 * 投屏大屏（SYNC DECK V3 原型 scr-wall）：44px 时钟 + 健康状态行 +
 * 120px 大号脉冲带 + 46px 巨型 KPI + 底部信息带。挂墙场景只留
 * 「看得清」的遥测，Bento 详情面板留给常态概览（原因：大屏观看距离下
 * 列表文字不可读，签名件大字号才是主角；数据与常态概览共享缓存零加压）。
 */

const WEEKDAYS = [
  '星期日',
  '星期一',
  '星期二',
  '星期三',
  '星期四',
  '星期五',
  '星期六',
];

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 时钟拆段（纯函数出单测；不依赖 dayjs locale，星期文案自持） */
export function wallClockParts(now: Date): {
  clock: string;
  date: string;
  weekday: string;
} {
  return {
    clock: `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`,
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    weekday: WEEKDAYS[now.getDay()],
  };
}

/**
 * 「下次增量」卡降级文案：精确下次时刻需 schedules 数据质量支撑
 * [待确认]，先按原型批准的降级口径显示上次运行时间（原因：C5 计划评审定案）。
 */
export function wallNextSyncNote(lastSyncTime?: string): string {
  if (!lastSyncTime) return '今日未运行';
  return `上次 ${lastSyncTime.slice(0, 5)}`;
}

interface WallDeckProps {
  today: TodayStats;
  health?: HealthStatus;
}

const WallDeck: React.FC<WallDeckProps> = ({ today, health }) => {
  const { open } = useRunInspector();
  const queryClient = useQueryClient();
  const [now, setNow] = useState(() => new Date());

  // 与常态 PulseTicker 完全同构：overview 共享缓存只消费不建轮询，
  // pulse 查询运行中 3s 跟拍、空闲 30s（原因：全站轮询预算不因大屏翻倍）
  useQuery({
    queryKey: ['v1', 'overview'],
    queryFn: () => getOverview({ skipErrorHandler: true }),
  });
  const pulseReq = useQuery({
    queryKey: ['v1', 'runs', 'pulse'],
    queryFn: () =>
      listRuns({ page: 1, page_size: 64 }, { skipErrorHandler: true }),
    refetchInterval: () => {
      const ov = queryClient.getQueryData<V1Overview>(['v1', 'overview']);
      const st = ov?.active_run?.status;
      return st === 'running' || st === 'stopping' ? 3000 : 30000;
    },
  });

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') goWall(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearInterval(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const { clock, date, weekday } = wallClockParts(now);
  const ticks = buildTicks(pulseReq.data?.data ?? []);
  const overall = overallOf(health);
  const failCount = today.fail_count || 0;
  const successRate =
    today.success_rate != null ? today.success_rate.toFixed(1) : '0.0';

  return (
    <div className="wall-deck">
      <header className="wall-top">
        <span className="wall-clock-big">{clock}</span>
        <span className="wall-date">
          {date} {weekday}
        </span>
        <button
          type="button"
          className="wall-exit"
          onClick={() => goWall(false)}
        >
          退出投屏 · ESC
        </button>
      </header>

      <div className={`wall-status wall-status--${overall}`}>
        <span className="wall-status-dot" aria-hidden="true" />
        {OVERALL_LABEL[overall]} · 数据链路稳定
      </div>

      <div className="wall-ticks" role="img" aria-label="最近 64 次运行脉冲带">
        {ticks.length > 0 ? (
          ticks.map((t) => (
            <button
              key={t.run_id}
              type="button"
              className={`wall-tick wall-tick--${t.kind}`}
              title={t.label}
              aria-label={`检视运行 ${t.run_id}（${t.kind}）`}
              onClick={() => open(t.run_id)}
            />
          ))
        ) : (
          <span className="wall-ticks-empty">
            {pulseReq.isPending ? '载入脉冲…' : '暂无运行记录'}
          </span>
        )}
      </div>

      <div className="wall-kpis">
        <div className="wall-kpi">
          <span className="wall-kpi-label">今日运行</span>
          <b>{today.sync_count || 0}</b>
        </div>
        <div className="wall-kpi">
          <span className="wall-kpi-label">成功率</span>
          <b>
            {successRate}
            <i>%</i>
          </b>
        </div>
        <div className="wall-kpi">
          <span className="wall-kpi-label">失败</span>
          <b className={failCount > 0 ? 'is-danger' : undefined}>{failCount}</b>
        </div>
        <div className="wall-kpi">
          <span className="wall-kpi-label">增量节奏</span>
          <b className="wall-kpi-note">
            {wallNextSyncNote(today.last_sync_time)}
          </b>
        </div>
      </div>

      <footer className="wall-note">
        <span>SYNC DECK · KINGDEE DATA SYNC</span>
        <span className="wall-note-right">
          PULSE · LAST 64 RUNS · 上次同步{' '}
          {today.last_sync_time?.slice(0, 5) || '—'}
        </span>
      </footer>
    </div>
  );
};

export default WallDeck;
