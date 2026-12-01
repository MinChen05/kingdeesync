import { ExclamationCircleOutlined } from '@ant-design/icons';
import { Link } from '@umijs/max';
import { Empty, Space, Tooltip, Typography } from 'antd';
import React from 'react';
import Panel from '@/components/Panel';
import type { FormStat } from '@/types/form';

const { Text } = Typography;

interface ErrorFormsProps {
  forms: FormStat[];
  loading?: boolean;
  /** 面板标题（原因：概览「近 7 天异常表单」与监控「异常表单 Top3」共用
   *  同一列表形态，三套近似实现收敛为这一套可钻取版） */
  title?: React.ReactNode;
  /** 面板右上角附加内容（如「查看全部」链接） */
  extra?: React.ReactNode;
}

/**
 * 异常表单列表（统一可钻取版）：行点击跳 /monitor?form=xxx，
 * 由监控页错误日志面板承接 ?form= 过滤与重跑入口。
 *
 * 后端 GetRiskItems(3) 仅返回 3 条，标题名次文案以传入 title 为准
 * （原因：避免承诺不存在的名次；2026-12 审阅「三套合一」）。
 */
const ErrorForms: React.FC<ErrorFormsProps> = ({
  forms,
  loading,
  title = '异常表单',
  extra,
}) => {
  return (
    <Panel
      title={
        <Space>
          <ExclamationCircleOutlined style={{ color: 'var(--tk-error)' }} />
          {title}
        </Space>
      }
      loading={loading}
      extra={extra}
    >
      {forms.length > 0 ? (
        <div className="space-y-2">
          {forms.map((form, index) => (
            <Link
              key={form.form_name}
              // 钻取到监控页错误日志（原因：排障动线「谁在失败→为什么失败」
              // 一站承接，替代原先不可点的死列表行）
              to={`/monitor?form=${encodeURIComponent(form.form_name)}`}
              className="list-row interactive-list"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                textDecoration: 'none',
              }}
            >
              <span className="error-rank">{index + 1}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <Tooltip
                  title={form.last_error || undefined}
                  placement="topLeft"
                >
                  <Text
                    strong
                    style={{
                      color: 'var(--tk-text)',
                      fontSize: 13,
                      display: 'block',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {form.form_name}
                  </Text>
                </Tooltip>
              </div>
              <Text type="secondary" style={{ flexShrink: 0 }}>
                失败 {(form.failed_records || 0).toLocaleString()} 条
              </Text>
            </Link>
          ))}
        </div>
      ) : (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无异常数据"
        />
      )}
    </Panel>
  );
};

export type { ErrorFormsProps };
export { ErrorForms };
export default ErrorForms;
