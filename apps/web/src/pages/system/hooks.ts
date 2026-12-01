import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { V1Diagnostics } from '@/services/v1';
import {
  archiveSystem,
  getDiagnostics,
  getSystemConfig,
  getVersion,
  testConnections,
} from '@/services/v1';
import type { ConfigData } from './types';

/** useSystemPage 返回值类型 */
interface UseSystemPageResult {
  config: ConfigData;
  configLoading: boolean;
  version: string;
  diagnostics: V1Diagnostics;
  diagLoading: boolean;
  archiveLogs: (daysToKeep: number) => Promise<unknown>;
  archiving: boolean;
  testConnections: () => Promise<unknown>;
  testing: boolean;
}

/**
 * system 页面数据 Hook — v1 版诊断，旧版配置。
 *
 * 诊断和连接测试使用 v1 API。
 * 配置和归档仍使用旧接口（v1 尚无对应端点）。
 */
export function useSystemPage(): UseSystemPageResult {
  const queryClient = useQueryClient();
  // 配置信息（v1）
  const configReq = useQuery({
    queryKey: ['v1', 'config'],
    queryFn: getSystemConfig,
  });
  const config = (configReq.data ?? {}) as ConfigData;

  // 版本信息（v1）
  const versionReq = useQuery({
    queryKey: ['v1', 'version'],
    queryFn: getVersion,
  });
  const version = versionReq.data?.version || '';

  // 诊断信息（v1）
  const diagReq = useQuery({
    queryKey: ['v1', 'diagnostics'],
    queryFn: getDiagnostics,
  });
  const diagnostics = diagReq.data ?? {
    kingdee_api: { status: 'unknown' },
    database: { status: 'unknown' },
    scheduler: { status: 'unknown' },
    log_service: { status: 'unknown' },
  };

  // 归档日志（v1）
  // skipErrorHandler：MaintenancePanel 自行 catch 弹「归档失败+原因」，全局再弹
  // 会两条文案同屏（原因：2026-12 审阅「谁 catch 谁弹错」收敛）
  const archiveReq = useMutation({
    mutationFn: (daysToKeep: number) =>
      archiveSystem(daysToKeep, { skipErrorHandler: true }),
    onSuccess: () => {
      // Refresh diagnostics after archive
      queryClient?.invalidateQueries({ queryKey: ['v1', 'diagnostics'] });
    },
  });

  // 测试连接（v1）
  const testReq = useMutation({
    // 包一层无参调用：testConnections 现在接受可选 opts，直接透传会让
    // mutateAsync 签名要求显式 variables 参数，破坏 `() => Promise<unknown>` 契约
    mutationFn: () => testConnections(),
    onSuccess: () => {
      queryClient?.invalidateQueries({ queryKey: ['v1', 'diagnostics'] });
    },
  });

  return {
    config,
    configLoading: configReq.isPending,
    version,
    diagnostics,
    diagLoading: diagReq.isPending,
    archiveLogs: archiveReq.mutateAsync,
    archiving: archiveReq.isPending,
    testConnections: testReq.mutateAsync,
    testing: testReq.isPending,
  };
}
