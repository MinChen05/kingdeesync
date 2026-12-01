import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import QueryState from './QueryState';

describe('QueryState 查询三态包装器', () => {
  it('正常态直接渲染 children', () => {
    render(<QueryState>内容区</QueryState>);
    expect(screen.getByText('内容区')).toBeInTheDocument();
  });

  it('isPending 展示骨架屏并隐藏内容', () => {
    render(<QueryState isPending>内容区</QueryState>);
    expect(screen.queryByText('内容区')).not.toBeInTheDocument();
    expect(document.querySelector('.ant-skeleton')).not.toBeNull();
  });

  it('isError 展示错误与后端原始信息，且优先于 loading', () => {
    render(
      <QueryState isPending isError error={new Error('连接被拒绝')}>
        内容区
      </QueryState>,
    );
    expect(screen.getByText('数据加载失败')).toBeInTheDocument();
    expect(screen.getByText('连接被拒绝')).toBeInTheDocument();
    expect(screen.queryByText('内容区')).not.toBeInTheDocument();
  });

  it('错误态点击重试回调 onRetry', () => {
    const onRetry = vi.fn();
    render(
      <QueryState isError error={new Error('boom')} onRetry={onRetry}>
        内容
      </QueryState>,
    );
    fireEvent.click(screen.getByRole('button', { name: /重试/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('isEmpty 展示空态文案', () => {
    render(
      <QueryState isEmpty emptyText="还没有运行记录">
        内容
      </QueryState>,
    );
    expect(screen.getByText('还没有运行记录')).toBeInTheDocument();
    expect(screen.queryByText('内容')).not.toBeInTheDocument();
  });

  it('error 与 empty 同时成立时错误态优先（挂了不能被当成没数据）', () => {
    render(
      <QueryState isError error={new Error('服务不可用')} isEmpty>
        内容
      </QueryState>,
    );
    expect(screen.getByText('数据加载失败')).toBeInTheDocument();
  });
});
