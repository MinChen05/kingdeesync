import type { MenuDataItem } from '@ant-design/pro-components';
import type { RequestConfig, RunTimeLayoutConfig } from '@umijs/max';
import { Link, useLocation } from '@umijs/max';
import { App, ConfigProvider } from 'antd';
import React, { useEffect } from 'react';

import defaultSettings, { themeConfig } from '../config/defaultSettings';
import ErrorBoundary from './components/ErrorBoundary';
import GlobalSyncIndicator from './components/GlobalSyncIndicator';
import SyncLogo from './components/Logo';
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
  return (
    <ConfigProvider theme={themeConfig}>
      <App>
        <RequestErrorBridge />
        <div className="app-route-frame" key={location.pathname}>
          {children}
        </div>
        <GlobalSyncIndicator />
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
  // 分组标题（原因：V3 信息架构按 观测/操作/配置 三分组重排菜单）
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

export const layout: RunTimeLayoutConfig = ({ initialState }) => {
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
      }));
      // V3 三分组：路由保持扁平，分组在菜单层组装（原因：见 routes.ts 注释，
      // 无 path 的分组父节点会令 exportStatic 构建崩溃）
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
    menuHeaderRender: () => (
      <div className="brand-lockup">
        <SyncLogo size={32} />
        <span className="brand-name">金蝶数据同步</span>
      </div>
    ),
    avatarProps: {
      src: '',
      title: '',
      render: () => null,
    },
    menuItemRender: (item, dom) =>
      item.path ? (
        <Link to={item.path} prefetch>
          {dom}
        </Link>
      ) : (
        dom
      ),
    links: initialState?.version
      ? [
          <div key="version" className="sider-version">
            <span>SYNC CONSOLE</span>
            <span>v{initialState.version}</span>
          </div>,
        ]
      : [],
    childrenRender: (children) => <AppContent>{children}</AppContent>,
    ...initialState?.settings,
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
