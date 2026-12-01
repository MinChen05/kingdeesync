import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { getDiagnostics, getOverview, listRuns } from '@/services/v1';
import type { FormStat } from '@/types/form';
import { toHistoryRun } from './mappers';
import type { DiagInfo, StatsSummary } from './types';

const DEFAULT_STATS: StatsSummary = {
  total_runs: 0,
  success_runs: 0,
  failed_runs: 0,
  partial_runs: 0,
  total_records: 0,
  success_records: 0,
  failed_records: 0,
  avg_duration_sec: 0,
  success_rate: 0,
  period_days: 30,
};

/**
 * monitor 页面数据 Hook — v1 版。
 *
 * 使用 v1 API 获取运行列表和诊断信息。
 * 统计摘要从运行列表聚合计算。
 */
export function useMonitorPage() {
  // 「近 30 天」统计口径必须落到查询窗口上：此前只取最近 100 条再标 30 天，
  // 默认调度（工作日每 2h 增量 + 周日全量）下 30 天远超 100 条，成功率与均值
  // 实际只反映最近约 4 天（原因：2026-12 审阅——统计口径与标签一致）。
  // 后端 from_date/to_date 按 YYYY-MM-DD 解析（start_time < to+24h）。
  const { fromDate, toDate } = useMemo(() => {
    const end = new Date();
    const start = new Date(end.getTime() - 29 * 24 * 3600 * 1000);
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    return { fromDate: fmt(start), toDate: fmt(end) };
  }, []);
  // 运行列表（用于统计和最近异常）；仍留 page_size=100 上界防止极端高频下无界拉取
  const runsReq = useQuery({
    queryKey: ['v1', 'runs', 'stats-window', fromDate],
    queryFn: () =>
      listRuns({ from_date: fromDate, to_date: toDate, page_size: 100 }),
  });

  // 从运行列表聚合统计摘要
  const stats = useMemo(() => {
    const runs = runsReq.data?.data ?? [];
    if (runs.length === 0) return DEFAULT_STATS;
    const total_runs = runs.length;
    const success_runs = runs.filter((r) => r.status === 'success').length;
    const failed_runs = runs.filter(
      (r) => r.status === 'failed' || r.status === 'failed_abnormal_exit',
    ).length;
    const partial_runs = runs.filter((r) => r.status === 'partial').length;
    const total_records = runs.reduce((s, r) => s + r.total_records, 0);
    const success_records = runs.reduce((s, r) => s + r.success_records, 0);
    const failed_records = runs.reduce((s, r) => s + r.failed_records, 0);
    const avg_duration_sec =
      runs.reduce((s, r) => s + r.duration_seconds, 0) / total_runs;
    return {
      total_runs,
      success_runs,
      failed_runs,
      partial_runs,
      total_records,
      success_records,
      failed_records,
      avg_duration_sec,
      success_rate: total_runs > 0 ? (success_runs / total_runs) * 100 : 0,
      period_days: 30,
    };
  }, [runsReq.data]);

  // 最近异常（最近 5 条失败/部分运行）
  const recentErrors = useMemo(
    () =>
      (runsReq.data?.data ?? [])
        .filter(
          (r) =>
            r.status === 'failed' ||
            r.status === 'failed_abnormal_exit' ||
            r.status === 'partial',
        )
        .slice(0, 5)
        .map(toHistoryRun),
    [runsReq.data],
  );

  // 异常表单 — 从 overview.risks 获取（后端已按 go_sync_errors 聚合）
  // 与全站 overview 缓存键共用（消费 GlobalSyncIndicator 的 3s 轮询数据）
  const overviewReq = useQuery({
    queryKey: ['v1', 'overview'],
    queryFn: () => getOverview({ skipErrorHandler: true }),
  });
  // @/types/form 的 FormStat 除 form_name 外全部可选，映射结果天然满足，
  // 无需 as 断言（原因：2026-12 审阅——删除掩盖类型问题的整对象断言）
  const topErrors = useMemo<FormStat[]>(() => {
    const risks = overviewReq.data?.risks ?? [];
    return risks.map((r) => ({
      form_name: r.form_name,
      failed_records: r.failure_count,
      total_runs: 0,
    }));
  }, [overviewReq.data]);

  // 诊断信息（v1）
  const diagReq = useQuery({
    queryKey: ['v1', 'diagnostics'],
    queryFn: getDiagnostics,
  });
  const diagInfo: DiagInfo = {
    kingdee_api: diagReq.data?.kingdee_api,
    database: diagReq.data?.database,
    scheduler: diagReq.data?.scheduler,
    log_service: diagReq.data?.log_service,
  };

  return {
    stats,
    statsLoading: runsReq.isPending,
    recentErrors,
    recentErrorsLoading: runsReq.isPending,
    topErrors,
    topErrorsLoading: overviewReq.isPending,
    diagInfo,
    diagLoading: diagReq.isPending,
    refreshDiag: diagReq.refetch,
    refreshStats: runsReq.refetch,
  };
}
