import { Progress, Table, Typography } from 'antd';
import React from 'react';
import SyncStatusTag from '@/components/SyncStatusTag';
import { formatDuration } from '@/utils/format';
import type { RunFormDetail } from '../types';

const { Text, Paragraph } = Typography;

interface FormDetailTableProps {
  forms: RunFormDetail[];
  /** Inspector 400px 窄面板形态：只留排障关键字段（表单/状态/总记录/失败），
   *  撤写入进度条与耗时列、撤 scroll 固定头（原因：media query 不随 Drawer
   *  宽度触发，六列在 368px 内容宽里横向溢出且固定表头列组错位） */
  compact?: boolean;
}

/** 表单状态 → 进度条颜色 */
const STATUS_BAR_COLOR: Record<string, string> = {
  success: 'var(--tk-success)',
  partial: 'var(--tk-warning)',
  failed: 'var(--tk-error)',
  running: 'var(--tk-primary)',
};

/** 表单明细表格（含成功占比进度条 + 错误展开行） */
const COMPACT_KEEP_KEYS = ['form_name', 'status', 'total_records', 'failed'];
/** compact 下收窄定宽列，把空间让给表单名（原因：368px 内容宽减去展开列
 *  后，沿用全页列宽只剩 ~40px 给表单列，四个汉字竖排） */
const COMPACT_WIDTHS: Record<string, number> = {
  status: 72,
  total_records: 76,
  failed: 56,
};

const FormDetailTable: React.FC<FormDetailTableProps> = ({
  forms,
  compact,
}) => {
  const columns = [
    {
      title: '表单',
      dataIndex: 'form_name',
      key: 'form_name',
      render: (v: string) => (
        <Text strong style={{ color: 'var(--tk-text)', fontSize: 13 }}>
          {v}
        </Text>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (v: string) => <SyncStatusTag status={v} />,
    },
    {
      title: '总记录',
      dataIndex: 'total_records',
      key: 'total_records',
      width: 90,
      render: (v: number) => (
        <Text style={{ fontVariantNumeric: 'tabular-nums' }}>
          {(v || 0).toLocaleString()}
        </Text>
      ),
    },
    {
      title: '写入',
      key: 'written',
      width: 130,
      render: (_: unknown, r: RunFormDetail) => {
        const written = (r.inserted || 0) + (r.updated || 0);
        const total = r.total_records || 0;
        const pct = total > 0 ? Math.round((written / total) * 100) : 100;
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Progress
              percent={pct}
              size="small"
              showInfo={false}
              strokeColor={STATUS_BAR_COLOR[r.status] || 'var(--tk-primary)'}
              railColor="var(--tk-border)"
              style={{ flex: 1, minWidth: 40, margin: 0 }}
            />
            <Text style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
              {written.toLocaleString()}
            </Text>
          </div>
        );
      },
    },
    {
      title: '失败',
      dataIndex: 'failed',
      key: 'failed',
      width: 80,
      render: (v: number) => (
        <Text
          style={{
            color: v > 0 ? 'var(--tk-error)' : 'var(--tk-muted)',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {(v || 0).toLocaleString()}
        </Text>
      ),
    },
    {
      title: '耗时',
      dataIndex: 'duration_seconds',
      key: 'duration_seconds',
      width: 90,
      render: (v: number) => (
        <Text style={{ fontVariantNumeric: 'tabular-nums' }}>
          {formatDuration(v)}
        </Text>
      ),
    },
  ];

  const visibleColumns = compact
    ? columns
        .filter((c) => COMPACT_KEEP_KEYS.includes(String(c.key)))
        .map((c) => ({
          ...c,
          width: COMPACT_WIDTHS[String(c.key)] ?? c.width,
        }))
    : columns;

  return (
    <section className="monitor-form-details" aria-label="运行表单明细">
      <div className="monitor-section-heading">
        <Text strong>表单明细</Text>
        <span className="monitor-count-badge">{forms.length} 个</span>
      </div>
      <Table<RunFormDetail>
        className="monitor-table monitor-form-table"
        columns={visibleColumns}
        dataSource={forms}
        rowKey="form_name"
        size="small"
        pagination={false}
        scroll={compact ? undefined : { y: 300 }}
        expandable={{
          rowExpandable: (r) => !!r.error_message,
          expandedRowRender: (r) => (
            <Paragraph
              className="!mb-0"
              style={{
                fontSize: 12,
                color: 'var(--tk-error)',
                whiteSpace: 'pre-wrap',
                background: 'var(--tk-error-soft)',
                borderRadius: 8,
                padding: '8px 12px',
              }}
            >
              {r.error_message}
            </Paragraph>
          ),
        }}
      />
    </section>
  );
};

export { FormDetailTable };
