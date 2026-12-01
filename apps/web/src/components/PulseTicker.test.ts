import { describe, expect, it } from 'vitest';
import type { V1Run } from '@/services/v1';
import { buildTicks, tickKindFor } from './PulseTicker';

/** 造一条最小可用的 V1Run（原因：buildTicks 只读 run_id/status/sync_type/started_at） */
const run = (overrides: Partial<V1Run> = {}): V1Run => ({
  run_id: 'run-x',
  status: 'success',
  sync_type: 'incremental',
  started_at: '2026-12-01 14:00:00',
  duration_seconds: 60,
  total_records: 10,
  success_records: 10,
  failed_records: 0,
  form_count: 1,
  success_forms: 1,
  failed_forms: 0,
  ...overrides,
});

describe('tickKindFor 状态→tick 语义档', () => {
  it.each([
    ['success', 'success'],
    ['failed', 'failed'],
    ['failed_abnormal_exit', 'failed'],
    ['running', 'running'],
    ['stopping', 'running'],
    ['partial', 'partial'],
    ['queued', 'idle'],
    ['未知状态', 'idle'],
  ] as const)('%s → %s', (status, kind) => {
    expect(tickKindFor(status)).toBe(kind);
  });
});

describe('buildTicks 脉冲序列构建', () => {
  it('倒序渲染：最新一条贴右缘（列表新→旧 → 渲染旧→新）', () => {
    const ticks = buildTicks([
      run({ run_id: 'newest' }),
      run({ run_id: 'middle' }),
      run({ run_id: 'oldest' }),
    ]);
    expect(ticks.map((t) => t.run_id)).toEqual(['oldest', 'middle', 'newest']);
  });

  it('截断到最近 64 条', () => {
    const runs = Array.from({ length: 100 }, (_, i) =>
      run({ run_id: `run-${i}` }),
    );
    const ticks = buildTicks(runs);
    expect(ticks).toHaveLength(64);
    // slice(0,64) 先取前 64（即最新 64 条）再倒序：右缘仍是 run-0
    expect(ticks[63].run_id).toBe('run-0');
    expect(ticks[0].run_id).toBe('run-63');
  });

  it('浮签文案拼接类型、状态与 MM-DD HH:mm', () => {
    const [tick] = buildTicks([
      run({
        run_id: 'run-label',
        status: 'partial',
        sync_type: 'full',
        started_at: '2026-12-01 09:30:00',
      }),
    ]);
    expect(tick.label).toBe('full · partial · 12-01 09:30');
  });

  it('缺失 started_at 时浮签不拼出悬空分隔符', () => {
    const [tick] = buildTicks([run({ started_at: undefined })]);
    expect(tick.label).toBe('incremental · success');
  });

  it('空列表得到空 ticks', () => {
    expect(buildTicks([])).toEqual([]);
  });
});
