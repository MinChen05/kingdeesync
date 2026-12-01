import type { V1Form, V1Run } from '@/services/v1';

/**
 * ⌘K 命令面板数据层（SYNC DECK V3 签名件 C3）。
 *
 * 命令是纯数据 + action 判别联合，执行语义归组件层（原因：过滤/构建逻辑
 * 无副作用可完整单测，React 与 API 依赖不渗入本文件）。
 */

export type CommandAction =
  | { type: 'navigate'; path: string }
  | { type: 'wall'; on: boolean }
  | { type: 'inspect'; runId: string }
  | { type: 'start-sync' };

export interface PaletteCommand {
  id: string;
  label: string;
  /** 右侧说明（快捷键位/异常计数/「需确认」提示） */
  hint?: string;
  group: '导航' | '表单' | '运行' | '操作';
  /** 附加匹配文本（拼音首字母/别名等，空格分隔） */
  keywords?: string;
  /** 写操作：Enter 后须二次确认（架构决策：⌘K 允许写操作但 Modal.confirm 把关） */
  danger?: boolean;
  action: CommandAction;
}

/** 静态导航命令（页面清单与图标轨道同源；投屏与发起同步是原型指定动作） */
export const STATIC_COMMANDS: PaletteCommand[] = [
  {
    id: 'nav-overview',
    label: '系统概览',
    group: '导航',
    keywords: 'overview gt',
    action: { type: 'navigate', path: '/overview' },
  },
  {
    id: 'nav-runs',
    label: '运行记录',
    group: '导航',
    keywords: 'runs history lxjl',
    action: { type: 'navigate', path: '/runs' },
  },
  {
    id: 'nav-monitor',
    label: '监控分析',
    group: '导航',
    keywords: 'monitor jkfx',
    action: { type: 'navigate', path: '/monitor' },
  },
  {
    id: 'nav-sync',
    label: '同步管理',
    group: '导航',
    keywords: 'sync tbgl',
    action: { type: 'navigate', path: '/sync' },
  },
  {
    id: 'nav-schedule',
    label: '任务调度',
    group: '导航',
    keywords: 'schedule rwpd',
    action: { type: 'navigate', path: '/schedule' },
  },
  {
    id: 'nav-data',
    label: '数据配置',
    group: '导航',
    keywords: 'data sjpz',
    action: { type: 'navigate', path: '/data' },
  },
  {
    id: 'nav-system',
    label: '系统管理',
    group: '导航',
    keywords: 'system xtgl',
    action: { type: 'navigate', path: '/system' },
  },
  {
    id: 'act-wall',
    label: '投屏模式',
    hint: '全屏大屏',
    group: '操作',
    keywords: 'wall dashboard tpms',
    action: { type: 'wall', on: true },
  },
  {
    id: 'act-start-sync',
    label: '发起增量同步',
    hint: '写操作 · 回车后需确认',
    group: '操作',
    keywords: 'start run incremental zqtbl',
    danger: true,
    action: { type: 'start-sync' },
  },
];

/** 表单命令：命中跳同步管理页（表单选择的实操现场）；hint 带积压异常数 */
export function buildFormCommands(forms: V1Form[]): PaletteCommand[] {
  return forms.map((f) => ({
    id: `form-${f.form_name}`,
    label: f.form_name,
    hint: f.error_count > 0 ? `积压异常 ${f.error_count}` : undefined,
    group: '表单' as const,
    keywords: `${f.form_name} form bd`,
    action: { type: 'navigate' as const, path: '/sync' },
  }));
}

/** run_id 前缀至少 8 位才出深链命令（原因：短前缀命中过宽，误触成本高） */
export const RUN_PREFIX_MIN = 8;

/**
 * 运行深链命令：输入是已知 run_id 的前缀时给出（原因：后端 getRun 不支持
 * 前缀查询，前缀跳转必 404，故只在脉冲流缓存的真实 id 里匹配；数据零新增
 * 请求——复用 ticker 的 ['v1','runs','pulse']）。
 */
export function buildRunCommands(
  runs: V1Run[],
  query: string,
): PaletteCommand[] {
  const q = query.trim().toLowerCase();
  if (q.length < RUN_PREFIX_MIN) return [];
  return runs
    .filter((r) => r.run_id.toLowerCase().startsWith(q))
    .slice(0, 5)
    .map((r) => ({
      id: `run-${r.run_id}`,
      label: `检视运行 ${r.run_id.slice(0, 13)}…`,
      hint: `${r.sync_type} · ${r.status}`,
      group: '运行' as const,
      keywords: `${r.run_id} run ys`,
      action: { type: 'inspect' as const, runId: r.run_id },
    }));
}

/** 单命令匹配得分：0 不匹配；3 前缀命中 > 2 label 包含 > 1 仅关键词包含 */
function scoreCommand(cmd: PaletteCommand, q: string): number {
  const label = cmd.label.toLowerCase();
  if (label.startsWith(q)) return 3;
  if (label.includes(q)) return 2;
  if ((cmd.keywords || '').toLowerCase().includes(q)) return 1;
  return 0;
}

/**
 * 过滤 + 打分排序 + 截断（空查询返回原序全量——面板首屏即命令总览）。
 * sort 用稳定排序，同分保持声明序（原因：导航组天然排在表单组前）。
 */
export function filterCommands(
  query: string,
  commands: PaletteCommand[],
  limit = 8,
): PaletteCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands.slice(0, limit);
  return commands
    .map((cmd) => ({ cmd, score: scoreCommand(cmd, q) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.cmd)
    .slice(0, limit);
}
