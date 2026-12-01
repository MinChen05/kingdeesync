import { CompressOutlined, DesktopOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import dayjs from 'dayjs';
import React, { useEffect, useState } from 'react';
import type { HealthStatus } from '../hooks';

/**
 * 投屏模式（V3）：?wall=1 时 ProLayout 隐藏侧栏/顶栏（见 app.tsx layout），
 * 概览即整块大屏，替代旧 /dashboard 独立看板页。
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
function goWall(on: boolean) {
  window.location.search = on ? '?wall=1' : '';
}

type Overall = 'ok' | 'error' | 'unknown';

const OVERALL_LABEL: Record<Overall, string> = {
  ok: '全部服务正常',
  error: '存在异常服务',
  unknown: '服务状态未知',
};

function overallOf(health?: HealthStatus): Overall {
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

/**
 * 概览页头操作区：常态为「投屏模式」入口；投屏态吸收旧看板的
 * 健康胶囊 + 实时时钟，并提供 Esc 快捷退出（原因：大屏挂墙时无人碰鼠标，
 * 键盘是唯一退出口）。
 */
const WallHeader: React.FC<{ health?: HealthStatus }> = ({ health }) => {
  const wall = isWallMode();
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!wall) return;
    const timer = setInterval(() => setNow(new Date()), 1000);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') goWall(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearInterval(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [wall]);

  if (!wall) {
    return (
      <Button
        size="small"
        icon={<DesktopOutlined />}
        onClick={() => goWall(true)}
      >
        投屏模式
      </Button>
    );
  }

  const overall = overallOf(health);
  return (
    <div className="wall-header-meta">
      <span className={`wall-overall wall-overall--${overall}`}>
        <span className="wall-status-dot" aria-hidden="true" />
        {OVERALL_LABEL[overall]}
      </span>
      <time className="wall-clock" dateTime={now.toISOString()}>
        {dayjs(now).format('YYYY-MM-DD HH:mm:ss')}
      </time>
      <Button
        size="small"
        icon={<CompressOutlined />}
        onClick={() => goWall(false)}
      >
        退出投屏 Esc
      </Button>
    </div>
  );
};

export default WallHeader;
