import { describe, expect, it } from 'vitest';
import type { V1Form, V1Run } from '@/services/v1';
import {
  buildFormCommands,
  buildRunCommands,
  filterCommands,
  RUN_PREFIX_MIN,
  STATIC_COMMANDS,
} from './commands';

const form = (overrides: Partial<V1Form> = {}): V1Form => ({
  form_name: '仓库',
  enabled: true,
  record_count: 100,
  error_count: 0,
  ...overrides,
});

const run = (run_id: string): V1Run => ({
  run_id,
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
});

describe('filterCommands', () => {
  it('空查询返回原序全量（截断 limit），导航组保持声明序在前', () => {
    const out = filterCommands('', STATIC_COMMANDS);
    expect(out[0].id).toBe('nav-overview');
    expect(out.every((c) => STATIC_COMMANDS.includes(c))).toBe(true);
  });

  it('中文标签前缀命中优先于包含命中', () => {
    const out = filterCommands('同', STATIC_COMMANDS);
    expect(out[0].label).toBe('同步管理'); // 前缀 3 分
    // 「发起增量同步」含「同」字，包含命中排其后
    expect(out.map((c) => c.id)).toContain('act-start-sync');
    expect(out.findIndex((c) => c.id === 'nav-sync')).toBeLessThan(
      out.findIndex((c) => c.id === 'act-start-sync'),
    );
  });

  it('英文关键词匹配（keywords 兜底）', () => {
    const out = filterCommands('monitor', STATIC_COMMANDS);
    expect(out[0].id).toBe('nav-monitor');
  });

  it('大小写不敏感', () => {
    expect(filterCommands('OVerview', STATIC_COMMANDS)[0].id).toBe(
      'nav-overview',
    );
  });

  it('limit 截断生效', () => {
    expect(filterCommands('', STATIC_COMMANDS, 3)).toHaveLength(3);
  });

  it('无任何命中返回空数组', () => {
    expect(filterCommands('不存在的命令xyz', STATIC_COMMANDS)).toEqual([]);
  });

  it('查询首尾空白被忽略', () => {
    expect(filterCommands('  同  ', STATIC_COMMANDS)[0].label).toBe('同步管理');
  });
});

describe('buildFormCommands', () => {
  it('每个表单一条命令，hint 仅在积压异常>0 时展示', () => {
    const cmds = buildFormCommands([
      form({ form_name: '仓库' }),
      form({ form_name: '销售订单', error_count: 7 }),
    ]);
    expect(cmds).toHaveLength(2);
    expect(cmds[0].hint).toBeUndefined();
    expect(cmds[1].hint).toBe('积压异常 7');
    expect(cmds[0].action).toEqual({ type: 'navigate', path: '/sync' });
  });
});

describe('buildRunCommands run_id 前缀深链', () => {
  const runs = [run('7f03bd6e-f151-4d95-b6d1-35cc1e7ed8ed')];

  it(`短于 ${RUN_PREFIX_MIN} 位前缀不出命令（防误触）`, () => {
    expect(buildRunCommands(runs, '7f03')).toEqual([]);
  });

  it('≥8 位前缀命中缓存中的真实 run_id', () => {
    const cmds = buildRunCommands(runs, '7f03bd6e');
    expect(cmds).toHaveLength(1);
    expect(cmds[0].action).toEqual({
      type: 'inspect',
      runId: '7f03bd6e-f151-4d95-b6d1-35cc1e7ed8ed',
    });
  });

  it('大小写混输仍可匹配', () => {
    expect(buildRunCommands(runs, '7F03BD6E')).toHaveLength(1);
  });

  it('未命中返回空', () => {
    expect(buildRunCommands(runs, 'deadbeef')).toEqual([]);
  });

  it('命中过多截断到 5 条', () => {
    // 公共前缀 aaaa0000 恰 8 位（达 RUN_PREFIX_MIN 门槛），尾位区分 9 条
    const many = Array.from({ length: 9 }, (_, i) => run(`aaaa0000${i}-xxxx`));
    expect(buildRunCommands(many, 'aaaa0000')).toHaveLength(5);
  });
});

describe('写操作标记', () => {
  it('「发起增量同步」是唯一 danger 命令（二次确认的判定依据）', () => {
    const dangers = STATIC_COMMANDS.filter((c) => c.danger);
    expect(dangers.map((c) => c.id)).toEqual(['act-start-sync']);
  });
});
