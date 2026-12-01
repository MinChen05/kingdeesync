import { DesktopOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import React from 'react';
import type { HealthStatus } from '../hooks';

/**
 * 投屏模式（V3）：?wall=1 时 ProLayout 隐藏侧栏/顶栏（见 app.tsx layout），
 * 概览切换为 WallDeck 大屏（时钟/大脉冲带/巨型 KPI），替代旧 /dashboard 独立看板页。
 */
export function isWallMode(): boolean {
  return (
    typeof window !== 'undefined' && window.location.search.includes('wall=1')
  );
}

/**
 * 整页跳转切换投屏（原因：ProLayout 的 menuRender/headerRender 在 layout
 * 运行时读 window.location.search 一次，SPA 内改查询参数不会重算侧栏显隐；
 * kiosk 场景可接受一次刷新，换取不做 layout 状态注入的复杂度）
 */
export function goWall(on: boolean) {
  window.location.search = on ? '?wall=1' : '';
}

export type Overall = 'ok' | 'error' | 'unknown';

export const OVERALL_LABEL: Record<Overall, string> = {
  ok: '全部服务正常',
  error: '存在异常服务',
  unknown: '服务状态未知',
};

export function overallOf(health?: HealthStatus): Overall {
  if (!health) return 'unknown';
  const items = [
    health.kingdee_api,
    health.database,
    health.scheduler,
    health.log_service,
  ];
  if (items.some((item) => !item)) return 'unknown';
  // 显式 `item &&`：some 的守卫不会让 every 回调收窄类型（原因：HealthStatus
  // 字段可选，TS strict 下 every 里 item 仍可能 undefined）
  if (items.every((item) => item && item.status === 'ok')) return 'ok';
  return 'error';
}

/** 常态概览页头「投屏模式」入口（投屏态的退出/时钟/健康在 WallDeck 内） */
const WallHeader: React.FC = () => (
  <Button size="small" icon={<DesktopOutlined />} onClick={() => goWall(true)}>
    投屏模式
  </Button>
);

export default WallHeader;
