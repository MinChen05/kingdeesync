import type { ProLayoutProps } from '@ant-design/pro-components';
import type { ThemeConfig } from 'antd';
import { theme as antdTheme } from 'antd';

/**
 * SYNC DECK V3 深色主题（原因：前端重构定稿为深色任务控制台方向，
 * antd 组件层与 CSS 变量层 --tk-* 同步换暗，二者令牌位一一对应）
 */
export const themeConfig: ThemeConfig = {
  algorithm: antdTheme.darkAlgorithm,
  token: {
    fontFamily:
      "AlibabaSans, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans SC', sans-serif",
    colorPrimary: '#00b368',
    colorInfo: '#61b8ff',
    colorSuccess: '#3dffa0',
    colorWarning: '#ffc85c',
    colorError: '#ff6f6f',
    colorText: '#dbe9e0',
    colorTextSecondary: '#8ba697',
    colorBgLayout: '#0a0e0c',
    colorBgContainer: '#0f1613',
    colorBgElevated: '#101a15',
    colorBorder: '#1e2b25',
    colorBorderSecondary: '#182420',
    borderRadius: 10,
    controlHeight: 40,
    motionDurationMid: '0.2s',
  },
  components: {
    Button: {
      fontWeight: 500,
      primaryShadow: '0 4px 16px rgba(0, 179, 104, 0.28)',
    },
    Table: {
      headerBg: '#131d18',
      headerColor: '#8ba697',
      rowHoverBg: '#131d18',
    },
    Card: {
      headerBg: 'transparent',
    },
    Tabs: {
      itemSelectedColor: '#3dffa0',
      inkBarColor: '#3dffa0',
    },
    Drawer: {
      colorBgElevated: '#0d1411',
    },
    Modal: {
      contentBg: '#0f1613',
      headerBg: '#0f1613',
    },
  },
};

const Settings: ProLayoutProps = {
  navTheme: 'realDark',
  colorPrimary: '#00b368',
  layout: 'side',
  contentWidth: 'Fluid',
  fixedHeader: true,
  fixSiderbar: true,
  colorWeak: false,
  title: '',
  logo: false,
  iconfontUrl: '',
  siderWidth: 232,
  token: {
    bgLayout: '#0a0e0c',
    sider: {
      colorMenuBackground: '#0b1410',
      colorTextMenu: 'rgba(219, 233, 224, 0.6)',
      colorTextMenuSelected: '#3dffa0',
      colorBgMenuItemSelected: 'rgba(61, 255, 160, 0.1)',
      colorTextMenuActive: '#3dffa0',
    },
    pageContainer: {
      colorBgPageContainer: 'transparent',
      paddingInlinePageContainerContent: 32,
      paddingBlockPageContainerContent: 28,
    },
    header: {
      colorBgHeader: 'rgba(10, 14, 12, 0.88)',
      heightLayoutHeader: 56,
    },
  },
};

export default Settings;
