import { useQuery } from '@tanstack/react-query';
import React from 'react';
import { getOverview } from '@/services/v1';

/**
 * 轨道「运行记录」图标的失败角标：今日失败运行数（SYNC DECK 原型徽标位）。
 *
 * 消费 ['v1','overview'] 共享缓存零新增请求（原因：GlobalSyncIndicator
 * 3s 恒轮询，此处只挂订阅；作为 ProLayout 菜单 icon 注入，须自带数据源）。
 */
const RailRunsBadge: React.FC = () => {
  const { data } = useQuery({
    queryKey: ['v1', 'overview'],
    queryFn: () => getOverview({ skipErrorHandler: true }),
  });
  const fails = data?.today?.fail_count ?? 0;
  if (!fails) return null;
  return (
    <span
      className="rail-badge"
      // role=img 让 aria-label 生效（原因：裸 span 无 role，无障碍属性会被
      // 判无效；角标数字对读屏用户需读成完整语义而非单个数字）
      role="img"
      title={`今日 ${fails} 次失败运行`}
      aria-label={`今日 ${fails} 次失败运行`}
    >
      {fails > 99 ? '99+' : fails}
    </span>
  );
};

export default RailRunsBadge;
