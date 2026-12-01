import { CloseOutlined, RedoOutlined } from '@ant-design/icons';
import { Link } from '@umijs/max';
import { Select, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import React from 'react';
import { DotIndicator } from '@/components/DotIndicator';
import type { V1RunEvent } from '@/services/v1';

const { Text } = Typography;

const LEVEL_META: Record<
  string,
  { color: string; text: string; dot: 'ok' | 'error' | 'unknown' }
> = {
  ERROR: { color: 'var(--tk-error)', text: '错误', dot: 'error' },
  WARNING: { color: 'var(--tk-warning)', text: '警告', dot: 'unknown' },
  INFO: { color: 'var(--tk-primary)', text: '信息', dot: 'ok' },
};

/** 日志行派生类型：antd 6 废弃 rowKey 函数的 index 参数（函数带第二参即告警），
 *  而 V1RunEvent 无唯一 ID、created_at 同秒可重复，故在数据层预生成稳定行键 */
type LogRow = V1RunEvent & { _rid: string };

/** 日志列定义（含级别指示灯渲染） */
const useLogColumns = (): ColumnsType<LogRow> => [
  {
    title: '级别',
    dataIndex: 'level',
    key: 'level',
    width: 90,
    render: (v: string) => {
      const meta = LEVEL_META[v] || {
        color: 'var(--tk-dim)',
        text: v,
        dot: 'unknown',
      };
      return (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12,
            color: meta.color,
          }}
        >
          <DotIndicator level={meta.dot} />
          {meta.text}
        </span>
      );
    },
  },
  {
    title: '表单',
    dataIndex: 'form_name',
    key: 'form_name',
    width: 180,
    render: (v: string) => (
      <Text strong style={{ color: 'var(--tk-text)', fontSize: 13 }}>
        {v || '-'}
      </Text>
    ),
  },
  {
    title: '错误信息',
    dataIndex: 'message',
    key: 'message',
    ellipsis: true,
    render: (v: string) => <span style={{ fontSize: 13 }}>{v || '-'}</span>,
  },
  {
    title: '时间',
    dataIndex: 'created_at',
    key: 'created_at',
    width: 165,
    render: (v: string) => (
      <Text type="secondary" style={{ fontSize: 12 }}>
        {v || '-'}
      </Text>
    ),
  },
  {
    title: '操作',
    key: 'action',
    width: 100,
    render: (_: unknown, record: LogRow) =>
      record.form_name ? (
        <Link
          to={`/sync?forms=${encodeURIComponent(record.form_name)}`}
          style={{ fontSize: 12, color: 'var(--tk-primary)' }}
        >
          <RedoOutlined /> 重跑该表单
        </Link>
      ) : null,
  },
];

/** 日志筛选栏 */
interface LogFilterBarProps {
  focusForm: string;
  level: string;
  days: number;
  logCount: number;
  onLevelChange: (v: string) => void;
  onDaysChange: (v: number) => void;
  onClearFocusForm: () => void;
}

const LogFilterBar: React.FC<LogFilterBarProps> = ({
  focusForm,
  level,
  days,
  logCount,
  onLevelChange,
  onDaysChange,
  onClearFocusForm,
}) => {
  return (
    <fieldset
      className="filter-toolbar monitor-filter-toolbar monitor-log-filters"
      aria-label="错误日志筛选"
    >
      {focusForm && (
        <Tag
          closable
          closeIcon={<CloseOutlined />}
          onClose={onClearFocusForm}
          color="blue"
          style={{ marginInlineEnd: 0 }}
        >
          表单：{focusForm}
        </Tag>
      )}
      <Select
        value={level}
        onChange={onLevelChange}
        aria-label="按日志级别筛选"
        className="monitor-log-filters__select"
        options={[
          { value: '', label: '全部级别' },
          { value: 'ERROR', label: '仅错误' },
          { value: 'WARNING', label: '仅警告' },
        ]}
      />
      <Select
        value={days}
        onChange={onDaysChange}
        aria-label="按日志时间范围筛选"
        className="monitor-log-filters__select"
        options={[
          { value: 1, label: '近 1 天' },
          { value: 3, label: '近 3 天' },
          { value: 7, label: '近 7 天' },
          { value: 30, label: '近 30 天' },
        ]}
      />
      <Text
        type="secondary"
        className="monitor-filter-toolbar__summary"
        aria-live="polite"
      >
        共 {logCount} 条
      </Text>
    </fieldset>
  );
};

export type { LogFilterBarProps, LogRow };
export { LogFilterBar, useLogColumns };
