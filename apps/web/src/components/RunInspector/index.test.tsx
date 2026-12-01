import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from 'antd';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as v1 from '@/services/v1';
import { RunInspectorProvider, useRunInspector } from '.';

vi.mock('@/services/v1', async (importOriginal) => {
  const actual = await importOriginal<typeof v1>();
  return {
    ...actual,
    getRun: vi.fn(),
    retryFailedForms: vi.fn(),
  };
});

const mockNavigate = vi.fn();
vi.mock('@umijs/max', () => ({
  useNavigate: () => mockNavigate,
}));

/** Inspector 内容（RunSummary 等）依赖 App.useApp 与 react-query */
const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <App>{children}</App>
    </QueryClientProvider>
  );
};

/** 探针子组件：验证任意层级都能经 Context 打开面板 */
const Opener: React.FC<{ runId: string }> = ({ runId }) => {
  const { open } = useRunInspector();
  return (
    <button type="button" onClick={() => open(runId)}>
      打开检视
    </button>
  );
};

const successRun = {
  run_id: 'run-inspect',
  status: 'success',
  sync_type: 'incremental',
  started_at: '2026-12-01 10:00:00',
  finished_at: '2026-12-01 10:02:00',
  duration_seconds: 120,
  total_records: 100,
  success_records: 100,
  failed_records: 0,
  form_count: 3,
  success_forms: 3,
  failed_forms: 0,
};

describe('RunInspector 全局检视面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('open 后打开 Drawer 并按 runId 取数', async () => {
    vi.mocked(v1.getRun).mockResolvedValue(successRun);
    render(
      <RunInspectorProvider>
        <Opener runId="run-inspect" />
      </RunInspectorProvider>,
      { wrapper: createWrapper() },
    );

    fireEvent.click(screen.getByRole('button', { name: '打开检视' }));

    expect(await screen.findByText('运行检视')).toBeInTheDocument();
    await waitFor(() => {
      expect(v1.getRun).toHaveBeenCalledWith('run-inspect');
    });
    // run_id 在面板头与运行摘要两处出现
    expect(screen.getAllByText('run-inspect').length).toBeGreaterThan(0);
  });

  it('「完整页面」跳深链并关闭面板', async () => {
    vi.mocked(v1.getRun).mockResolvedValue(successRun);
    render(
      <RunInspectorProvider>
        <Opener runId="run-inspect" />
      </RunInspectorProvider>,
      { wrapper: createWrapper() },
    );

    fireEvent.click(screen.getByRole('button', { name: '打开检视' }));
    // 正则匹配：antd icon 自带 aria-label="export" 会拼进按钮可及名称，
    // 精确名匹配不到（原因：accessible name 为 "export 完整页面"）
    fireEvent.click(await screen.findByRole('button', { name: /完整页面/ }));

    expect(mockNavigate).toHaveBeenCalledWith('/runs/run-inspect');
    await waitFor(() => {
      expect(screen.queryByText('运行检视')).not.toBeInTheDocument();
    });
  });

  it('未 open 时不渲染面板内容也不请求（原因：惰性挂载防无效 getRun）', () => {
    render(
      <RunInspectorProvider>
        <span>空白页</span>
      </RunInspectorProvider>,
      { wrapper: createWrapper() },
    );
    expect(screen.queryByText('运行检视')).not.toBeInTheDocument();
    expect(v1.getRun).not.toHaveBeenCalled();
  });
});
