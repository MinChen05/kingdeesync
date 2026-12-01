import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import ErrorForms from './ErrorForms';

// Link 以 <a href> 模拟（原因：断言钻取目标即可，无需真实路由器；
// Panel/antd 不依赖 @umijs/max）
vi.mock('@umijs/max', () => ({
  Link: ({
    to,
    children,
    ...rest
  }: {
    to: string;
    children: React.ReactNode;
  } & Record<string, unknown>) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

describe('ErrorForms 统一异常表单组件', () => {
  it('每行钻取到监控页错误日志（?form= 过滤），标题与计数可定制', () => {
    render(
      <ErrorForms
        forms={[
          { form_name: '物料', failed_records: 12, last_error: '连接超时' },
          { form_name: '销售订单', failed_records: 3 },
        ]}
        title="近 7 天异常表单"
      />,
    );
    expect(screen.getByText('近 7 天异常表单')).toBeInTheDocument();
    const rows = screen.getAllByRole('link');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute('href', '/monitor?form=%E7%89%A9%E6%96%99');
    expect(rows[1]).toHaveAttribute(
      'href',
      '/monitor?form=%E9%94%80%E5%94%AE%E8%AE%A2%E5%8D%95',
    );
    expect(screen.getByText('失败 12 条')).toBeInTheDocument();
  });

  it('空列表展示空态而非空白', () => {
    render(<ErrorForms forms={[]} />);
    expect(screen.getByText('暂无异常数据')).toBeInTheDocument();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });
});
