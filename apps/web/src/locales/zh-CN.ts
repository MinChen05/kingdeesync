/**
 * 最小化 locale 文件：消除 ProLayout 菜单国际化报错，并提供 ErrorBoundary 中文文案。
 * （原因：ProLayout 内部硬编码 intl.formatMessage({ id: 'menu.XXX' })，
 *  即使 locale 插件关闭也会报错；ErrorBoundary 的 app.error.* 键缺失时
 *  会回退到 defaultMessage 英文，此处补齐中文）
 */
export default {
  'menu.overview': '系统概览',
  // dashboard 键随独立看板页删除而移除；补 runs（原因：V3 新菜单项，
  // ProLayout 仍会按 menu.<name> 查 intl，缺键会在控制台告警）
  'menu.runs': '运行记录',
  'menu.sync': '同步管理',
  'menu.schedule': '任务调度',
  'menu.data': '数据配置',
  'menu.monitor': '监控分析',
  'menu.system': '系统管理',
  // V3 轨道三分组标题（原因：分组在菜单层以中文名组装，ProLayout 按
  // menu.<name> 查 intl，缺键出 React Intl 告警；键含排版空格须原样匹配
  // app.tsx menuNameMap）
  'menu.观 测': '观 测',
  'menu.操 作': '操 作',
  'menu.配 置': '配 置',

  'app.error.render.title': '页面出错了',
  'app.error.render.description': '抱歉，页面发生错误，请刷新页面或返回首页。',
  'app.error.chunk.title': '页面资源加载失败',
  'app.error.chunk.description.offline':
    '网络连接已断开，请检查网络后重新加载页面。',
  'app.error.chunk.description.online': '页面资源加载失败，请刷新页面重试。',
  'app.error.retry': '重试',
  'app.error.reload': '重新加载',
  'app.error.home': '返回首页',
};
