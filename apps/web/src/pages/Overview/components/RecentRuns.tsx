import { ArrowRightOutlined } from '@ant-design/icons';
import { Link } from '@umijs/max';
import { Empty, Typography } from 'antd';
import React from 'react';
import Panel from '@/components/Panel';
import { useRunInspector } from '@/components/RunInspector';
import { formatDuration } from '@/utils/format';
import type { RecentRun } from '../hooks';

const { Text } = Typography;

interface RecentRunsProps {
  recent: RecentRun[];
  loading?: boolean;
}

const STATUS_COLOR: Record<string, string> = {
  success: 'var(--tk-success)',
  failed: 'var(--tk-error)',
  failed_abnormal_exit: 'var(--tk-error)',
  partial: 'var(--tk-warning)',
  running: 'var(--tk-primary)',
};

const getStatusColor = (status: string) =>
  STATUS_COLOR[status] || 'var(--tk-dim)';

const RecentRuns: React.FC<RecentRunsProps> = ({ recent, loading }) => {
  // 全局 Inspector 句柄（原因：行点击就地排障，深链语义保留在 href）
  const { open } = useRunInspector();
  return (
    <Panel
      title="最近同步运行"
      loading={loading}
      extra={
        <Link to="/runs" style={{ fontSize: 13, color: 'var(--tk-primary)' }}>
          查看全部 <ArrowRightOutlined />
        </Link>
      }
    >
      {recent.length > 0 ? (
        <div className="space-y-2">
          {recent.map((run) => (
            <Link
              key={run.id || run.run_id || run.start_time}
              // 点击开全局 Inspector（C2 双入口：href 保留深链语义，
              // 新标签/右键仍可达路由页；无 run_id 的旧数据回退列表页）
              to={run.run_id ? `/runs/${run.run_id}` : '/runs'}
              onClick={(e) => {
                if (run.run_id) {
                  e.preventDefault();
                  open(run.run_id);
                }
              }}
              className="recent-run-row"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '11px 12px',
                border: '1px solid transparent',
                borderRadius: 10,
                textDecoration: 'none',
              }}
            >
              <span
                className="recent-run-dot"
                style={{ backgroundColor: getStatusColor(run.status) }}
              />
              <Text
                strong
                style={{
                  color: 'var(--tk-text)',
                  fontSize: 13,
                  flex: 1,
                  minWidth: 120,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {run.task_name || run.form_name || '-'}
              </Text>
              <div className="recent-run-meta">
                <span>{(run.record_count || 0).toLocaleString()} 条</span>
                <span>·</span>
                <span>
                  {run.duration_seconds
                    ? formatDuration(run.duration_seconds)
                    : '-'}
                </span>
                <span>·</span>
                <span>{run.start_time || '-'}</span>
              </div>
            </Link>
          ))}
        </div>
      ) : (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无同步记录"
        />
      )}
    </Panel>
  );
};

export default RecentRuns;
