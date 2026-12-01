import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@umijs/max';
import { App } from 'antd';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useRunInspector } from '@/components/RunInspector';
import { createRun, listForms, listRuns } from '@/services/v1';
import { startSyncNotice } from '@/utils/syncError';
import type { PaletteCommand } from './commands';
import {
  buildFormCommands,
  buildRunCommands,
  filterCommands,
  STATIC_COMMANDS,
} from './commands';

/**
 * ⌘K 命令面板（SYNC DECK V3 签名件 C3）。
 *
 * 自绘轻量面板（遮罩 + 560px 卡片 + 搜索框 + 单列表），零新依赖；
 * 命令三路合并：静态导航/操作、表单（['v1','forms'] 缓存）、run_id 前缀
 * 深链（['v1','runs','pulse'] ticker 缓存——排障直达 Inspector）。
 * 写操作「发起增量同步」经 modal.confirm 二次确认后才 createRun
 * （架构决策：⌘K 允许写操作但须把关）。挂载于 AppContent，wall 态同样
 * 可用（原因：快捷键是全局能力，不因展示模式失效）。
 */

interface CmdkCtx {
  open: () => void;
}

const Ctx = createContext<CmdkCtx | null>(null);

export function useCommandPalette(): CmdkCtx {
  const ctx = useContext(Ctx);
  if (!ctx) {
    throw new Error('useCommandPalette 必须在 CommandPaletteProvider 内使用');
  }
  return ctx;
}

export const CommandPaletteProvider: React.FC<{
  children: React.ReactNode;
}> = ({ children }) => {
  const [visible, setVisible] = useState(false);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const navigate = useNavigate();
  const { open: openInspector } = useRunInspector();
  const { message, modal } = App.useApp();

  const openPanel = useCallback(() => {
    setQuery('');
    setHighlight(0);
    setVisible(true);
  }, []);
  const closePanel = useCallback(() => setVisible(false), []);

  // 全局 ⌘K / Ctrl+K（原因：照 WallMode keydown 样板，addEventListener +
  // cleanup 对称；toggle 支持面板内再按一次收起）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (visible) closePanel();
        else openPanel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, closePanel, openPanel]);

  // 面板打开才拉数据（原因：不为闲置快捷键常驻轮询）；forms 与 sync 页
  // 同键共享缓存，pulse 与 ticker 同键共享——常态下打开面板零新请求
  const formsReq = useQuery({
    queryKey: ['v1', 'forms'],
    queryFn: () => listForms(),
    enabled: visible,
    staleTime: 30_000,
  });
  const pulseReq = useQuery({
    queryKey: ['v1', 'runs', 'pulse'],
    queryFn: () =>
      listRuns({ page: 1, page_size: 64 }, { skipErrorHandler: true }),
    enabled: visible,
    staleTime: 5_000,
  });

  const allCommands = useMemo<PaletteCommand[]>(
    () => [
      ...STATIC_COMMANDS,
      ...buildFormCommands(formsReq.data ?? []),
      ...buildRunCommands(pulseReq.data?.data ?? [], query),
    ],
    [formsReq.data, pulseReq.data, query],
  );
  const items = useMemo(
    () => filterCommands(query, allCommands),
    [query, allCommands],
  );

  const startSync = useCallback(() => {
    modal.confirm({
      title: '发起增量同步？',
      content:
        '将立即按当前启用表单启动一轮增量同步。若已有任务在运行或授予排队拥堵，本次请求会被后端拦截。',
      okText: '发起同步',
      cancelText: '取消',
      onOk: async () => {
        try {
          // skipErrorHandler：409 双语义分流文案在此弹，全局再弹会两条冲突
          //（原因：「谁 catch 谁弹错」约定）
          await createRun(
            { sync_type: 'incremental' },
            { skipErrorHandler: true },
          );
          message.success('增量同步已启动');
          closePanel();
          navigate('/sync');
        } catch (err) {
          const notice = startSyncNotice(err);
          if (notice.level === 'warning') message.warning(notice.text);
          else message.error(notice.text);
          throw err; // 让 Modal 保持打开可重试（原因：拦截不代表用户放弃）
        }
      },
    });
  }, [modal, message, navigate, closePanel]);

  const exec = useCallback(
    (cmd: PaletteCommand) => {
      switch (cmd.action.type) {
        case 'navigate':
          navigate(cmd.action.path);
          closePanel();
          break;
        case 'wall':
          // 整页跳转（原因：布局配置仅整页加载时求值，同 DeckHeader 投屏按钮）
          window.location.href = '/overview?wall=1';
          break;
        case 'inspect':
          openInspector(cmd.action.runId);
          closePanel();
          break;
        case 'start-sync':
          startSync();
          break;
      }
    },
    [navigate, closePanel, openInspector, startSync],
  );

  const onPanelKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closePanel();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((h) => (items.length ? (h + 1) % items.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) =>
        items.length ? (h - 1 + items.length) % items.length : 0,
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const cmd = items[highlight];
      if (cmd) exec(cmd);
    }
  };

  return (
    <Ctx.Provider value={{ open: openPanel }}>
      {children}
      {visible && (
        <div className="cmdk-mask" onMouseDown={closePanel}>
          {/* 面板本体吞掉遮罩判定（原因：点击输入/列表不应误关） */}
          <div
            className="cmdk-panel"
            role="dialog"
            aria-label="命令面板"
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={onPanelKeyDown}
          >
            {/* 面板打开即聚焦搜索框是 cmdk/Raycast 的既定无障碍模式：
                键盘/读屏用户呼出面板的目的就是立刻输入（biome-ignore
                注释须紧贴目标行，故说明与指令分离） */}
            <input
              ref={inputRef}
              // biome-ignore lint/a11y/noAutofocus: 无障碍模式的既定例外，见上
              autoFocus
              className="cmdk-input"
              placeholder="搜索页面、表单，或粘贴运行 ID…"
              aria-label="命令搜索"
              value={query}
              onChange={(e) => {
                // 查询变化即重置高亮（原因：残留索引会指向错位命令；
                // 唯一变更入口在此，无需 effect 同步）
                setQuery(e.target.value);
                setHighlight(0);
              }}
            />
            {/* listbox/option 是命令面板的标准 ARIA 组合（同 cmdk）；
                键盘导航由容器 onKeyDown 统一处理 */}
            <ul
              className="cmdk-list"
              // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: 标准 listbox 模式，见上
              role="listbox"
              aria-label="命令列表"
            >
              {items.length > 0 ? (
                items.map((cmd, i) => (
                  <li
                    key={cmd.id}
                    // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: 标准 listbox 模式，见上
                    role="option"
                    // option 携 onClick 属交互角色须可聚焦；-1 不进 Tab 序列
                    //（原因：键盘导航由容器统一处理）
                    tabIndex={-1}
                    aria-selected={i === highlight}
                    className={`cmdk-item${i === highlight ? ' cmdk-item--active' : ''}${cmd.danger ? ' cmdk-item--danger' : ''}`}
                    onMouseEnter={() => setHighlight(i)}
                    onClick={() => exec(cmd)}
                  >
                    <span className="cmdk-item-label">{cmd.label}</span>
                    <span className="cmdk-item-hint">{cmd.hint}</span>
                    <span className="cmdk-item-group">{cmd.group}</span>
                  </li>
                ))
              ) : (
                <li className="cmdk-empty">没有匹配的命令</li>
              )}
            </ul>
            <div className="cmdk-footer">
              <span>↑↓ 导航</span>
              <span>⏎ 执行</span>
              <span>esc 关闭</span>
            </div>
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
};
