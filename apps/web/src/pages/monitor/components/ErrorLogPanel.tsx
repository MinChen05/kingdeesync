import { FileSearchOutlined, ReloadOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from '@umijs/max';
import { Button, Empty, Table } from 'antd';
import React, { useMemo, useState } from 'react';
import Panel from '@/components/Panel';
import QueryState from '@/components/QueryState';
import type { V1RunEvent } from '@/services/v1';
import { listLogs } from '@/services/v1';
import type { LogRow } from './LogColumns';
import { LogFilterBar, useLogColumns } from './LogColumns';

/**
 * 错误日志面板：排障主战场。
 */
const ErrorLogPanel: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const focusForm = searchParams.get('form') || '';
  const [level, setLevel] = useState('ERROR');
  const [days, setDays] = useState(7);

  const params = useMemo(() => {
    const p: {
      level?: string;
      form_name?: string;
      days?: number;
      limit: number;
    } = {
      limit: 50,
      days,
    };
    if (level) p.level = level;
    if (focusForm) p.form_name = focusForm;
    return p;
  }, [level, days, focusForm]);

  const logsReq = useQuery({
    queryKey: ['v1', 'logs', params],
    queryFn: () => listLogs(params),
  });
  const loading = logsReq.isPending;
  const logs: V1RunEvent[] = logsReq.data?.logs || [];
  const rows: LogRow[] = useMemo(
    () =>
      logs.map((r, i) => ({
        ...r,
        _rid: `${r.created_at}|${r.form_name}|${i}`,
      })),
    [logs],
  );

  const clearFocusForm = () => {
    searchParams.delete('form');
    setSearchParams(searchParams, { replace: true });
  };

  const columns = useLogColumns();

  return (
    <Panel
      title={
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <FileSearchOutlined style={{ color: 'var(--tk-error)' }} />
          错误日志
        </span>
      }
      // isError 时不能继续转圈盖住错误态（原因：B8——取数失败此前表现为
      // 永久 loading/空表，「挂了」与「没数据」不可区分）
      loading={loading && logs.length === 0 && !logsReq.isError}
      extra={
        <Button
          size="small"
          icon={<ReloadOutlined />}
          loading={logsReq.isRefetching}
          onClick={() => logsReq.refetch()}
          aria-label="刷新错误日志"
        >
          刷新
        </Button>
      }
    >
      <LogFilterBar
        focusForm={focusForm}
        level={level}
        days={days}
        logCount={logs.length}
        onLevelChange={setLevel}
        onDaysChange={setDays}
        onClearFocusForm={clearFocusForm}
      />
      {/* B8：错误态可见（带重试），空表由 Table 自身 emptyText 承接 */}
      <QueryState
        isError={logsReq.isError}
        error={logsReq.error}
        onRetry={() => logsReq.refetch()}
        isRetrying={logsReq.isFetching}
      >
        <Table<LogRow>
          className="monitor-table monitor-log-table"
          columns={columns}
          dataSource={rows}
          rowKey="_rid"
          size="small"
          loading={loading && logs.length > 0}
          pagination={false}
          scroll={{ x: 800 }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="该时间范围内无错误日志"
              />
            ),
          }}
          expandable={{
            rowExpandable: () => false, // v1 RunEvent 无 detail 字段
          }}
        />
      </QueryState>
    </Panel>
  );
};

export default ErrorLogPanel;
