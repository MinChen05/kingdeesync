import { describe, expect, it } from 'vitest';
import { wallClockParts, wallNextSyncNote } from './WallDeck';

describe('wallClockParts 时钟拆段', () => {
  it('24 小时制补零并给出日期与中文星期', () => {
    const parts = wallClockParts(new Date(2026, 11, 1, 9, 5, 7));
    expect(parts.clock).toBe('09:05:07');
    expect(parts.date).toBe('2026-12-01');
    expect(parts.weekday).toBe('星期二');
  });

  it('星期日/六边界正确', () => {
    expect(wallClockParts(new Date(2026, 11, 6)).weekday).toBe('星期日');
    expect(wallClockParts(new Date(2026, 11, 5)).weekday).toBe('星期六');
  });
});

describe('wallNextSyncNote 下次增量降级文案', () => {
  it('无记录显示今日未运行', () => {
    expect(wallNextSyncNote(undefined)).toBe('今日未运行');
    expect(wallNextSyncNote('')).toBe('今日未运行');
  });

  it('取上次同步时刻的 HH:mm', () => {
    expect(wallNextSyncNote('14:30:00')).toBe('上次 14:30');
  });
});
