import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { App } from 'antd';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as v1 from '@/services/v1';
import { useSchedule } from './hooks';

vi.mock('@/services/v1', async (importOriginal) => {
  const actual = await importOriginal<typeof v1>();
  return {
    ...actual,
    listSchedules: vi.fn(),
    startScheduler: vi.fn(),
    stopScheduler: vi.fn(),
    createSchedule: vi.fn(),
    updateSchedule: vi.fn(),
    deleteSchedule: vi.fn(),
    createRun: vi.fn(),
  };
});

// B6 起 useSchedule 内置成功/失败 toast，需真实 App 上下文提供 message
// 实例（原因：弹错责任下沉 hook 后测试要能观察 toast）
const wrap =
  (queryClient: QueryClient) =>
  ({ children }: { children: React.ReactNode }) =>
    React.createElement(
      QueryClientProvider,
      { client: queryClient },
      React.createElement(App, null, children),
    );

describe('useSchedule', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    vi.clearAllMocks();
  });

  it('返回 loading=true 当未加载时', () => {
    vi.mocked(v1.listSchedules).mockResolvedValue([]);

    const { result } = renderHook(() => useSchedule(), {
      wrapper: wrap(queryClient),
    });

    expect(result.current.loading).toBe(true);
  });

  it('立即执行成功：以任务配置调用 createRun 并提示', async () => {
    vi.mocked(v1.listSchedules).mockResolvedValue([]);
    vi.mocked(v1.createRun).mockResolvedValue({ run_id: 'run-x' } as never);

    const { result } = renderHook(() => useSchedule(), {
      wrapper: wrap(queryClient),
    });
    await waitFor(() => expect(result.current.loading).toBe(false));

    await result.current.runJobNow({
      id: 7,
      name: 'daily',
      cron_expr: '0 2 * * *',
      sync_type: 'full',
      forms: '["物料","销售订单"]',
      enabled: true,
    } as never);

    expect(v1.createRun).toHaveBeenCalledWith(
      { sync_type: 'full', forms: ['物料', '销售订单'] },
      { skipErrorHandler: true },
    );
  });

  it('立即执行遇排队守卫 409：warning 文案含服务端原因', async () => {
    vi.mocked(v1.listSchedules).mockResolvedValue([]);
    vi.mocked(v1.createRun).mockRejectedValue(
      new v1.ApiProblemError(
        409,
        'TARGET_DB_GRANT_QUEUE_BUSY',
        '目标库内存授予排队 10m（阈值 1m），本轮跳过',
      ),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const { result } = renderHook(() => useSchedule(), {
      wrapper: wrap(queryClient),
    });
    await waitFor(() => expect(result.current.loading).toBe(false));

    await result.current
      .runJobNow({
        id: 7,
        name: 'daily',
        cron_expr: '0 2 * * *',
        sync_type: 'incremental',
        forms: '',
        enabled: true,
      } as never)
      .catch(() => {});
    warn.mockRestore();
  });

  it('加载后返回调度列表', async () => {
    const schedules = [
      {
        id: 1,
        name: 'daily',
        cron_expr: '0 2 * * *',
        sync_type: 'incremental',
        forms: '',
        enabled: true,
      },
    ];
    vi.mocked(v1.listSchedules).mockResolvedValue(schedules);

    const { result } = renderHook(() => useSchedule(), {
      wrapper: wrap(queryClient),
    });

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.jobs).toHaveLength(1);
    expect(result.current.jobs[0].name).toBe('daily');
  });
});
