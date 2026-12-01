import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from 'antd';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as v1 from '@/services/v1';
import RunDetailPage from './detail';

vi.mock('@/services/v1', async (importOriginal) => {
  const actual = await importOriginal<typeof v1>();
  return {
    ...actual,
    getRun: vi.fn(),
    retryFailedForms: vi.fn(),
  };
});

// 路由页参数注入（原因：detail 页从 useParams 取 runId、useNavigate 返回列表）
const mockNavigate = vi.fn();
vi.mock('@umijs/max', () => ({
  useParams: () => ({ runId: 'run-retry' }),
  useNavigate: () => mockNavigate,
}));

/**
 * 每个用例使用独立 QueryClient，避免缓存串扰；
 * 关闭 retry 让失败用例快速落定。
 */
const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      {/* antd 6 的 useApp() 需真实 App 包装才有 message 实例（原因：断言 toast 文案） */}
      <App>{children}</App>
    </QueryClientProvider>
  );
};

/** partial 运行详情：failed_forms>0 使重试按钮渲染 */
const partialRun = {
  run_id: 'run-retry',
  status: 'partial' as const,
  sync_type: 'incremental' as const,
  started_at: '2026-11-12 20:00:00',
  finished_at: '2026-11-12 20:02:18',
  duration_seconds: 138,
  total_records: 419,
  success_records: 418,
  failed_records: 1,
  form_count: 21,
  success_forms: 20,
  failed_forms: 1,
};

describe('RunDetailPage 运行详情路由页', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('调用 getRun 获取数据（runId 来自路由参数）', async () => {
    vi.mocked(v1.getRun).mockResolvedValue({
      run_id: 'run-retry',
      status: 'success',
      sync_type: 'incremental',
      started_at: '2026-07-27 01:00:00',
      finished_at: '2026-07-27 01:05:30',
      duration_seconds: 330,
      total_records: 1000,
      success_records: 998,
      failed_records: 2,
      form_count: 5,
      success_forms: 5,
      failed_forms: 0,
    });

    render(<RunDetailPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(v1.getRun).toHaveBeenCalledWith('run-retry');
    });
    expect(await screen.findByText('运行详情')).toBeInTheDocument();
    // run_id 在页头与运行摘要两处展示，用 getAllByText 表达「页面已呈现该
    // run」而非锚定单一位置（原因：getByText 命中多节点会直接报错）
    expect(screen.getAllByText('run-retry').length).toBeGreaterThan(0);
  });

  // B8 契约拆分：取数失败与「未找到」是两种现场，不再共用空态
  //（原因：后端故障此前被伪装成无数据，排障方向被引偏）
  it('取数失败展示错误态与后端信息，可重试（不再伪装成未找到）', async () => {
    vi.mocked(v1.getRun).mockRejectedValue(new Error('not found'));

    render(<RunDetailPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('数据加载失败')).toBeInTheDocument();
    });
    expect(screen.getByText('not found')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /重试/ })).toBeInTheDocument();
    expect(screen.queryByText('未找到运行详情')).not.toBeInTheDocument();
  });

  it('取数成功但结果为空时显示「未找到运行详情」空态', async () => {
    vi.mocked(v1.getRun).mockResolvedValue(null as never);

    render(<RunDetailPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('未找到运行详情')).toBeInTheDocument();
    });
  });

  it('返回按钮跳回运行记录列表', async () => {
    vi.mocked(v1.getRun).mockResolvedValue(partialRun);
    render(<RunDetailPage />, { wrapper: createWrapper() });

    fireEvent.click(
      await screen.findByRole('button', { name: /返回运行记录/ }),
    );
    expect(mockNavigate).toHaveBeenCalledWith('/runs');
  });
});

describe('RunDetailPage 重试的 409 文案分支', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(v1.getRun).mockResolvedValue(partialRun);
  });

  /** 渲染页面并等待重试按钮出现，返回按钮元素 */
  const openWithRetryButton = async () => {
    render(<RunDetailPage />, { wrapper: createWrapper() });
    const btn = await screen.findByRole('button', {
      name: '重试 1 个失败表单',
    });
    return btn;
  };

  it('排队守卫拦截：提示服务端排队信息而非“任务正在运行”', async () => {
    const btn = await openWithRetryButton();
    vi.mocked(v1.retryFailedForms).mockRejectedValue(
      new v1.ApiProblemError(
        409,
        'TARGET_DB_GRANT_QUEUE_BUSY',
        '目标库内存授予排队 10m（阈值 1m），本轮跳过',
      ),
    );
    fireEvent.click(btn);
    await waitFor(() => {
      expect(screen.getByText(/目标库内存授予排队 10m/)).toBeInTheDocument();
    });
    expect(
      screen.queryByText(/请检查是否有同步任务正在运行/),
    ).not.toBeInTheDocument();
  });

  it('排队守卫拦截且 message 为空：走排队兜底文案', async () => {
    const btn = await openWithRetryButton();
    vi.mocked(v1.retryFailedForms).mockRejectedValue(
      new v1.ApiProblemError(409, 'TARGET_DB_GRANT_QUEUE_BUSY', ''),
    );
    fireEvent.click(btn);
    await waitFor(() => {
      expect(screen.getByText(/目标库内存授予排队拥堵/)).toBeInTheDocument();
    });
  });

  it('ALREADY_RUNNING：维持“检查是否有任务在运行”的原有文案', async () => {
    const btn = await openWithRetryButton();
    vi.mocked(v1.retryFailedForms).mockRejectedValue(
      new v1.ApiProblemError(409, 'ALREADY_RUNNING', 'busy'),
    );
    fireEvent.click(btn);
    await waitFor(() => {
      expect(
        screen.getByText('重试失败，请检查是否有同步任务正在运行'),
      ).toBeInTheDocument();
    });
  });

  it('重试成功：toast 提示并 refetch 详情', async () => {
    const btn = await openWithRetryButton();
    vi.mocked(v1.retryFailedForms).mockResolvedValue({ run_id: 'run-new' });
    const callsBefore = vi.mocked(v1.getRun).mock.calls.length;
    fireEvent.click(btn);
    await waitFor(() => {
      expect(v1.retryFailedForms).toHaveBeenCalledWith('run-retry', {
        skipErrorHandler: true,
      });
    });
    await waitFor(() => {
      expect(vi.mocked(v1.getRun).mock.calls.length).toBeGreaterThan(
        callsBefore,
      );
    });
  });
});
