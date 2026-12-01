/**
 * 金蝶数据同步工具 - Ant Design Pro 路由配置
 * name 使用英文 key，中文显示在 app.tsx 中映射（原因：避免 ProLayout 国际化报错）
 *
 * 注意：路由保持扁平，「观测 / 操作 / 配置」分组在 app.tsx 的 menuDataRender
 * 菜单层组装（原因：exportStatic 构建会遍历路由读取 path，无 path 的分组
 * 父节点会令其崩溃；菜单分组不依赖路由结构，ProLayout 按 menu 数据渲染）。
 * /dashboard 重定向到 /overview（原因：大屏职责被概览+投屏模式吸收，
 * 保留旧链接可达性，防止外部收藏死链）。
 */
export default [
  {
    path: '/overview',
    name: 'overview',
    icon: 'dashboard',
    component: './Overview',
  },
  {
    path: '/runs',
    name: 'runs',
    icon: 'history',
    component: './runs',
  },
  {
    // 动态参数路由必须带完整 path 且不可做成无 path 嵌套父路由
    // （原因：exportStatic 遍历路由读 path；hideInMenu 防止落入菜单 leftovers）
    path: '/runs/:runId',
    component: './runs/detail',
    hideInMenu: true,
  },
  {
    path: '/monitor',
    name: 'monitor',
    icon: 'radarChart',
    component: './monitor',
  },
  {
    path: '/sync',
    name: 'sync',
    icon: 'sync',
    component: './sync',
  },
  {
    path: '/schedule',
    name: 'schedule',
    icon: 'clockCircle',
    component: './schedule',
  },
  {
    path: '/data',
    name: 'data',
    icon: 'database',
    component: './data',
  },
  {
    path: '/system',
    name: 'system',
    icon: 'setting',
    component: './system',
  },
  {
    path: '/dashboard',
    redirect: '/overview',
  },
  {
    path: '/',
    redirect: '/overview',
  },
  {
    component: './404',
    path: '/*',
  },
];
