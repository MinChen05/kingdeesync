import { describe, expect, it } from 'vitest';
import type { V1DailyStat } from '@/services/v1';
import { heatLevel, heatTooltip } from './RunHeatmap';

const stat = (overrides: Partial<V1DailyStat> = {}): V1DailyStat => ({
  date: '2026-12-01',
  sync_count: 5,
  failed_count: 0,
  records: 100,
  ...overrides,
});

describe('heatLevel 五档绿阶分档', () => {
  it('无运行为 0 档', () => {
    expect(heatLevel(0, 10)).toBe(0);
  });

  it('按占峰值比例切档（<=25%→1，<=50%→2，<=75%→3，其余→4）', () => {
    expect(heatLevel(1, 4)).toBe(1);
    expect(heatLevel(2, 4)).toBe(2);
    expect(heatLevel(3, 4)).toBe(3);
    expect(heatLevel(4, 4)).toBe(4);
  });

  it('max=0 时非零计数兜底为满档（理论上不可达，防除零）', () => {
    expect(heatLevel(1, 0)).toBe(4);
  });

  it('单峰值日（count=max）必为最高档', () => {
    expect(heatLevel(7, 7)).toBe(4);
  });
});

describe('heatTooltip 浮签文案', () => {
  const days = [
    stat({ date: '2026-11-30', sync_count: 3 }),
    stat({ date: '2026-12-01', sync_count: 5 }),
  ];

  it('末位是今天、倒数第二是昨天', () => {
    expect(heatTooltip(days[1], 1, 2)).toContain('今天 · 5 次');
    expect(heatTooltip(days[0], 0, 2)).toContain('昨天 · 3 次');
  });

  it('更早日期退化为 MM-DD', () => {
    const three = [stat({ date: '2026-11-29' }), ...days];
    expect(heatTooltip(three[0], 0, 3)).toContain('11-29');
  });

  it('含失败与记录数按需拼接，零值不拼', () => {
    const bad = stat({ failed_count: 2, records: 1200 });
    expect(heatTooltip(bad, 0, 1)).toBe(
      '今天 · 5 次 · 1,200 条记录 · 含 2 次失败',
    );
    const quiet = stat({ sync_count: 0, records: 0, failed_count: 0 });
    expect(heatTooltip(quiet, 0, 1)).toBe('今天 · 0 次');
  });
});
