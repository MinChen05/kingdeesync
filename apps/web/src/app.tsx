import {
  AppstoreOutlined,
  CalendarOutlined,
  DatabaseOutlined,
  HistoryOutlined,
  LineChartOutlined,
  SettingOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import type { MenuDataItem } from '@ant-design/pro-components';
import type { RequestConfig, RunTimeLayoutConfig } from '@umijs/max';
import { Link, useLocation } from '@umijs/max';
import { App, ConfigProvider, Tooltip } from 'antd';
import React, { useEffect } from 'react';

import defaultSettings, { themeConfig } from '../config/defaultSettings';
import { CommandPaletteProvider } from './components/CommandPalette';
import DeckHeader from './components/DeckHeader';
import ErrorBoundary from './components/ErrorBoundary';
import GlobalSyncIndicator from './components/GlobalSyncIndicator';
import SyncLogo from './components/Logo';
import RailRunsBadge from './components/RailRunsBadge';
import { RunInspectorProvider } from './components/RunInspector';
import { errorConfig, registerMessageInstance } from './requestErrorConfig';
import { getVersion } from './services/v1';

function RequestErrorBridge(): null {
  const { message, notification } = App.useApp();
  useEffect(() => {
    registerMessageInstance(message, notification);
  }, [message, notification]);
  return null;
}

function AppContent({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  // 与 layout 运行时的 wall 判定保持一致（投屏按整页跳转进入）
  const wall = location.search.includes('wall=1');
  const frame = (
    <>
      {!wall && <DeckHeader />}
      <div
        className={`app-route-frame${wall ? ' app-route-frame--wall' : ''}`}
        key={location.pathname}
      >
        {children}
      </div>
      <GlobalSyncIndicator />
    </>
  );
  return (
    <ConfigProvider theme={themeConfig}>
      <App>
        <RequestErrorBridge />
        {/* 全局 Inspector 单例：wall 下也挂（投屏态概览仍渲染 RecentRuns，
            其点击句柄来自本 Provider；DeckHeader/ticker 仅常态渲染）。
            ⌘K 面板嵌于 Inspector 之内：run 深链命令要经 useRunInspector
            直达检视（原因：Provider 依赖顺序） */}
        <RunInspectorProvider>
          <CommandPaletteProvider>{frame}</CommandPaletteProvider>
        </RunInspectorProvider>
      </App>
    </ConfigProvider>
  );
}

export async function getInitialState(): Promise<{
  settings?: Partial<typeof defaultSettings>;
  version?: string;
}> {
  let version = '';
  try {
    const res = await getVersion();
    version = res?.version || '';
  } catch {
    version = '';
  }
  return { settings: defaultSettings, version };
}

const menuNameMap: Record<string, string> = {
  grpObserve: '观 测',
  grpOperate: '操 作',
  grpConfig: '配 置',
  overview: '系统概览',
  runs: '运行记录',
  sync: '同步管理',
  schedule: '任务调度',
  data: '数据配置',
  monitor: '监控分析',
  system: '系统管理',
};

// 66px 图标轨道专用图标（原因：routes.ts 的 icon 字符串依赖 iconfont，
// 本工程未接 iconfont 不会渲染；轨道收起态必须有图标，故在菜单数据层
// 注入 @ant-design/icons 组件。语义对齐 V3 原型 rail 的七枚 SVG）
const railIcons: Record<string, React.ReactNode> = {
  '/overview': <AppstoreOutlined />,
  // 运行记录角标：今日失败数（原型徽标位；组件自带共享缓存订阅）
  '/runs': (
    <span className="rail-icon">
      <HistoryOutlined />
      <RailRunsBadge />
    </span>
  ),
  '/monitor': <LineChartOutlined />,
  '/sync': <SyncOutlined />,
  '/schedule': <CalendarOutlined />,
  '/data': <DatabaseOutlined />,
  '/system': <SettingOutlined />,
};

export const layout: RunTimeLayoutConfig = () => {
  // 投屏模式（原因：V3 用 ?wall=1 把概览切成全屏大屏，替代独立大屏菜单，
  // 隐藏导航后内容区即整块屏幕。RunTimeLayoutConfig 参数不含 location，
  // 故读 window.location.search；投屏入口按大屏 kiosk 场景以整页跳转方式
  // 进入/退出，不依赖 SPA 内查询参数切换）
  const wall =
    typeof window !== 'undefined' && window.location.search.includes('wall=1');
  return {
    menuDataRender: (menuList: MenuDataItem[]) => {
      const named: MenuDataItem[] = menuList.map((item) => ({
        ...item,
        name: item.name ? menuNameMap[item.name] || item.name : item.name,
        icon: item.path ? railIcons[item.path] : undefined,
      }));
      // V3 三分组：路由保持扁平，分组在菜单层组装（原因：见 routes.ts 注释，
      // 无 path 的分组父节点会令 exportStatic 构建崩溃）。收起态配
      // menu.collapsedShowGroupTitle 后 ProLayout 保留分组并在组间自动插
      // divider（BaseMenu.js 内置），组标题进 hover popup——比手工在菜单项
      // 上画分隔线忠实（原因：className 不透传 rc-menu li，手工方案已实测否决）
      const groups: { key: string; paths: string[] }[] = [
        { key: 'grpObserve', paths: ['/overview', '/runs', '/monitor'] },
        { key: 'grpOperate', paths: ['/sync', '/schedule'] },
        { key: 'grpConfig', paths: ['/data', '/system'] },
      ];
      const grouped: MenuDataItem[] = groups.map((g) => ({
        name: menuNameMap[g.key],
        key: g.key,
        children: named.filter((i) => i.path && g.paths.includes(i.path)),
      }));
      const leftovers = named.filter(
        (i) => !i.path || !groups.some((g) => g.paths.includes(i.path ?? '')),
      );
      return [...grouped, ...leftovers];
    },
    bgLayoutImgList: [],
    footerRender: false,
    // 轨道收起态仅留 logo 格（原因：品牌全名移到顶栏双行标题，rail 顶部
    // 66px 格位放文字会溢出）
    menuHeaderRender: () => <SyncLogo size={30} />,
    avatarProps: {
      src: '',
      title: '',
      render: () => null,
    },
    // 收起态 rc-menu 不给 ItemGroup 子项出 popup/tooltip（实测），名称提示
    // 在此层补右向 Tooltip（原因：纯图标轨道无文字时 hover 名称是可访问性
    // 底线，原型 rail hover 同样出名称浮签）
    menuItemRender: (item, dom) =>
      item.path ? (
        <Tooltip title={item.name} placement="right">
          <Link to={item.path} prefetch>
            {dom}
          </Link>
        </Tooltip>
      ) : (
        dom
      ),
    childrenRender: (children) => <AppContent>{children}</AppContent>,
    // getInitialState 的 settings 即 defaultSettings，直接展开等价且不再
    // 依赖异步 initialState（原因：布局首帧不应等 initialState resolve）
    ...defaultSettings,
    // ===== V3 图标轨道（原型 rail：66px、常驻收起、无收起按钮）=====
    // collapsed 严格受控为 true：内部断点逻辑不再介入，配 breakpoint:false
    // 双保险；collapsedWidth 66 与原型 grid 首列一致（原因：轨道是 V3 定稿
    // 形态而非临时收起态，不允许用户展开回 232px 文字菜单）。
    // collapsedShowGroupTitle：收起态保留分组并在组间自动渲染 divider、
    // 组标题进 hover popup（原因：pro-components 3.x BaseMenu 内置行为，
    // 手工 className 分隔线方案实测不透传 li，已放弃）
    collapsed: true,
    breakpoint: false,
    collapsedButtonRender: false,
    // menu.type='group'：顶层带 children 的节点渲染为 ItemGroup 而非
    // SubMenu（BaseMenu L87 判定读的是全局 menu 配置，非菜单项自身）
    menu: { type: 'group', collapsedWidth: 66, collapsedShowGroupTitle: true },
    // 顶栏不走 ProLayout：3.x DefaultHeader 在 side 布局桌面端直接 return
    // null（headerTitleRender/headerContentRender/actionsRender 整链失效），
    // 改由 AppContent 挂载自制 DeckHeader（2026-12 dev 实测）
    ...(wall ? { menuRender: false, headerRender: false } : {}),
  };
};

export const request: RequestConfig = {
  ...errorConfig,
};

// 全局错误边界挂载（原因：Umi 4 不会自动为路由包 error boundary，此前组件
// 写好却零挂载，渲染抛错/发版后旧 chunk 失效都会整树卸载白屏；rootContainer
// 是 Umi 运行时插件，包住包括 layout 在内的整棵树）
export function rootContainer(container: React.ReactNode) {
  return <ErrorBoundary>{container}</ErrorBoundary>;
}

// react-query 全局默认（原因：默认 retry:3 + focus 重取在后端宕机时让每个
// 查询重试 3 次再弹全局错误，切回标签页还会集体重炸；收敛为快速失败，
// 轮询类查询本就有自己的 refetchInterval 兜底恢复）
export const reactQuery = {
  queryClient: {
    defaultOptions: {
      queries: {
        retry: 1,
        refetchOnWindowFocus: false,
      },
    },
  },
};
