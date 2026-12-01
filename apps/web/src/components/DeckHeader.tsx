import { DesktopOutlined, SearchOutlined } from '@ant-design/icons';
import { useModel } from '@umijs/max';
import { Button, Tooltip } from 'antd';
import React from 'react';

import { useCommandPalette } from './CommandPalette';
import PulseTicker from './PulseTicker';
import TopBarStatus from './TopBarStatus';

/**
 * V3 顶栏（SYNC DECK 56px）+ PULSE 脉冲流（其下 46px，两层 fixed）。
 *
 * 不走 ProLayout 的 headerTitleRender/headerContentRender/actionsRender——
 * pro-components 3.x DefaultHeader 在 `layout === 'side' && !isMobile` 时
 * 直接 return null，side 布局下整条 header 渲染链不执行（2026-12 dev 实测：
 * header 不渲染、actionsRender 被挪进收起轨道底部）。故自制 fixed 顶栏挂在
 * 内容区上方，left 让开 66px 图标轨道。（原因见上，实测证据在全站验收记录）
 */
const DeckHeader: React.FC = () => {
  const { initialState } = useModel('@@initialState');
  const version = initialState?.version;
  const { open: openPalette } = useCommandPalette();
  return (
    <>
      <header className="deck-header">
        <div className="deck-title">
          <span className="deck-title-main">SYNC DECK</span>
          <span className="deck-title-sub">KINGDEE DATA SYNC</span>
        </div>
        <TopBarStatus />
        <div className="deck-header-actions">
          {/* C3 落地：搜索位接命令面板（原因：与 ⌘K 快捷键同一 open 入口） */}
          <Tooltip title="命令面板 ⌘K">
            <Button
              type="text"
              icon={<SearchOutlined />}
              aria-label="打开命令面板"
              onClick={openPalette}
            />
          </Tooltip>
          <Tooltip title="投屏模式">
            <Button
              type="text"
              icon={<DesktopOutlined />}
              aria-label="投屏模式"
              // 整页跳转（原因：RunTimeLayoutConfig 仅整页加载时求值，SPA 内
              // 改 query 不会重建布局——与 WallMode 同一约束同一机制）
              onClick={() => {
                window.location.href = '/overview?wall=1';
              }}
            />
          </Tooltip>
          {version && <span className="deck-version">v{version}</span>}
        </div>
      </header>
      <PulseTicker />
    </>
  );
};

export default DeckHeader;
