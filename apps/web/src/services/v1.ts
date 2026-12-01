/**
 * v1 API 客户端 — 对应 /api/v1/* 端点。
 *
 * 与旧版 api.ts 的区别：
 * - 响应格式为 {"data": T, "meta": PageMeta} 或 {"error": {code, message}}
 * - 错误统一转为 ApiProblemError 抛出
 * - 类型从后端 v1 DTO 直接映射，不经过 ApiResponse 包装
 */

import { request } from '@umijs/max';

// ─── v1 响应信封 ───

interface Envelope<T> {
  data: T;
  meta?: PageMeta;
}

interface ProblemResponse {
  error: { code: string; message: string; details?: unknown };
}

export interface PageMeta {
  page: number;
  page_size: number;
  total: number;
}

// ─── 错误类型 ───

/**
 * v1 结构化错误，对应后端 Problem DTO。
 */
export class ApiProblemError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'ApiProblemError';
  }
}

// ─── v1 DTO ───

export interface V1RunForm {
  form_name: string;
  status: string;
  total_records: number;
  inserted: number;
  updated: number;
  deleted: number;
  failed: number;
  skipped: number;
  duration_seconds: number;
  error_message?: string;
}

export interface V1RunError {
  form_name: string;
  level: string;
  message: string;
  detail?: string;
  created_at: string;
}

export interface V1Run {
  run_id: string;
  status: string;
  sync_type: string;
  started_at?: string;
  finished_at?: string;
  duration_seconds: number;
  total_records: number;
  success_records: number;
  failed_records: number;
  form_count: number;
  success_forms: number;
  failed_forms: number;
  error_message?: string;
  forms?: V1RunForm[];
  errors?: V1RunError[];
}

export interface V1RunEvent {
  created_at: string;
  form_name: string;
  level: string;
  message: string;
}

export interface V1TodayStats {
  sync_count: number;
  success_rate: number;
  fail_count: number;
  avg_duration: number;
  last_sync_time?: string;
  yesterday_sync_count: number;
  yesterday_success_rate: number;
}

export interface V1HealthItem {
  status: string;
  response_ms?: number;
  today_calls?: number;
  conn_count?: number;
  uptime?: string;
  next_exec?: string;
  write_speed?: string;
  log_size?: string;
}

export interface V1HealthStatus {
  kingdee_api: V1HealthItem;
  database: V1HealthItem;
  scheduler: V1HealthItem;
  log_service: V1HealthItem;
}

export interface V1TrendDay {
  date: string;
  sync_count: number;
  records: number;
  success_rate: number;
}

/** GET /api/v1/stats/daily 单日聚合（30 天热图数据源；空日后端补零） */
export interface V1DailyStat {
  date: string;
  sync_count: number;
  failed_count: number;
  records: number;
}

export interface V1RiskItem {
  form_name: string;
  failure_count: number;
  last_error?: string;
}

export interface V1Overview {
  today: V1TodayStats;
  health: V1HealthStatus;
  active_run?: V1Run;
  trend: V1TrendDay[];
  risks: V1RiskItem[];
  recent_runs: V1Run[];
}

export interface V1Schedule {
  id: number;
  name: string;
  cron_expr: string;
  sync_type: string;
  forms: string;
  enabled: boolean;
  created_at?: string;
  updated_at?: string;
  last_run_at?: string;
  next_run_at?: string;
  last_status?: string;
}

export interface V1SchedulerStatus {
  enabled: boolean;
}

export interface V1Form {
  form_name: string;
  enabled: boolean;
  last_sync_time?: string;
  last_status?: string;
  record_count: number;
  error_count: number;
  form_id?: string;
  field_keys?: string;
  filter_string?: string;
  field_map?: Record<string, string>;
  default_values?: Record<string, unknown>;
}

export interface V1DataSource {
  id: string;
  name: string;
  type: string;
  status: string;
}

export interface V1DiagService {
  status: string;
  response_ms?: number;
}

export interface V1Diagnostics {
  kingdee_api: V1DiagService;
  database: V1DiagService;
  scheduler: V1DiagService;
  log_service: V1DiagService;
}

export type V1SystemConfig = Record<string, unknown>;

// ─── 请求辅助 ───

/**
 * 将 axios 抛出的 HTTP 错误转换为 ApiProblemError（携带真实 HTTP status）。
 * axios 对非 2xx 响应直接 reject，因此错误必须从 error.response 提取，
 * 而非响应体判型（原因：此前 status 恒为 0，调用方只能字符串匹配 409）。
 */
function normalizeV1Error(err: unknown): unknown {
  const response = (err as { response?: { status?: number; data?: unknown } })
    ?.response;
  if (typeof response?.status === 'number') {
    const body = response.data as Partial<ProblemResponse> | undefined;
    const problem =
      body && typeof body === 'object' && 'error' in body
        ? body.error
        : undefined;
    return new ApiProblemError(
      response.status,
      problem?.code ?? 'HTTP_ERROR',
      problem?.message ?? `HTTP ${response.status}`,
      problem?.details,
    );
  }
  return err;
}

/**
 * v1 请求的调用方选项。skipErrorHandler 抑制全局 errorHandler 弹错，
 * 供「调用方自行 catch 并弹错」的写操作使用（原因：2026-12 审阅——全局与
 * 页面级双重弹错曾致 409 场景两条冲突文案同屏；约定「谁 catch 谁弹错」）。
 */
export interface V1RequestOpts {
  skipErrorHandler?: boolean;
}

/** 信封缺 meta 时的兜底（原因：消除 meta! 非空断言，消费端均有 ?? 兜底） */
const FALLBACK_META: PageMeta = { page: 1, page_size: 0, total: 0 };

/** 内部完整选项 = 对外选项 + HTTP 语义字段（对外接口只暴露 V1RequestOpts） */
type V1InternalOpts = V1RequestOpts & {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  data?: unknown;
  // object 而非 Record：ListRunsParams 等接口无索引签名，窄类型会拒收
  params?: object;
};

/**
 * 发起 v1 请求并解包 data。若后端返回 error，抛出 ApiProblemError。
 */
async function v1Request<T>(url: string, opts?: V1InternalOpts): Promise<T> {
  const resp = await request<Envelope<T> | ProblemResponse>(
    url,
    opts ?? {},
  ).catch((err: unknown) => {
    throw normalizeV1Error(err);
  });

  // 兜底：2xx 响应体内含 error 信封（理论上不会出现，保留防御）
  if (resp && typeof resp === 'object' && 'error' in resp) {
    const err = (resp as ProblemResponse).error;
    throw new ApiProblemError(200, err.code, err.message, err.details);
  }

  return (resp as Envelope<T>).data;
}

/**
 * 发起 v1 分页请求，同时返回 data 和 meta。
 */
async function v1Paginated<T>(
  url: string,
  opts?: V1InternalOpts,
): Promise<{ data: T; meta: PageMeta }> {
  const resp = await request<Envelope<T> | ProblemResponse>(
    url,
    opts ?? {},
  ).catch((err: unknown) => {
    throw normalizeV1Error(err);
  });

  if (resp && typeof resp === 'object' && 'error' in resp) {
    const err = (resp as ProblemResponse).error;
    throw new ApiProblemError(200, err.code, err.message, err.details);
  }

  const envelope = resp as Envelope<T>;
  return { data: envelope.data, meta: envelope.meta ?? FALLBACK_META };
}

// ─── Runs ───

export interface ListRunsParams {
  status?: string;
  sync_type?: string;
  from_date?: string;
  to_date?: string;
  page?: number;
  page_size?: number;
}

export async function listRuns(params?: ListRunsParams, opts?: V1RequestOpts) {
  // opts 透传（原因：脉冲流 ticker 后台轮询需 skipErrorHandler，
  // 否则后端不可用时 30s/3s 一拍形成全局弹错风暴）
  return v1Paginated<V1Run[]>('/api/v1/runs', {
    method: 'GET',
    params,
    ...(opts || {}),
  });
}

export async function getRun(runId: string) {
  return v1Request<V1Run>(`/api/v1/runs/${runId}`, { method: 'GET' });
}

export async function listRunEvents(runId: string, opts?: V1RequestOpts) {
  return v1Request<V1RunEvent[]>(`/api/v1/runs/${runId}/events`, {
    method: 'GET',
    ...(opts || {}),
  });
}

/**
 * 创建运行（启动同步）— POST /api/v1/runs，冲突时后端返回 409 ALREADY_RUNNING。
 * 调用方自行处理 409 分流文案时应传 skipErrorHandler（原因：谁 catch 谁弹错）。
 */
export async function createRun(
  params: { forms?: string[]; sync_type: string },
  opts?: V1RequestOpts,
) {
  return v1Request<V1Run>('/api/v1/runs', {
    method: 'POST',
    data: params,
    ...(opts || {}),
  });
}

// ─── Sync 实时状态 / 停止 ───

/**
 * GET /api/v1/sync/status 返回体。后端按活动 run 快照或落库记录返回，
 * 无活动任务时返回 404 Problem（调用方按「空闲」处理，不当错误）。
 * form_stats 保留可选：当前后端两条返回路径均不下发，消费端按缺省处理。
 */
export interface V1SyncStatus {
  run_id: string;
  status: string;
  progress: number;
  current_form: string;
  message: string;
  elapsed_seconds: number;
  started_at: string;
  form_stats?: {
    form_name: string;
    fetched: number;
    inserted: number;
    errors: number;
    duration_sec: number;
    status: string;
    error_summary?: string;
  }[];
}

/**
 * 查询同步实时状态；不传 runId 时后端回落到当前活动 run。
 * 后台轮询务必 skipErrorHandler（原因：后端不可用时 3s 一次会形成 toast 风暴）。
 */
export async function getSyncStatus(runId?: string, opts?: V1RequestOpts) {
  return v1Request<V1SyncStatus>('/api/v1/sync/status', {
    method: 'GET',
    params: runId ? { run_id: runId } : undefined,
    ...(opts || {}),
  });
}

/** 停止同步 — POST /api/v1/sync/stop?run_id=xxx，返回 {run_id, status: 'stopping'} */
export async function stopSync(runId: string, opts?: V1RequestOpts) {
  return v1Request<{ run_id: string; status: 'stopping' }>(
    '/api/v1/sync/stop',
    {
      method: 'POST',
      params: { run_id: runId },
      ...(opts || {}),
    },
  );
}

// ─── Overview ───

export async function getOverview(opts?: V1RequestOpts) {
  return v1Request<V1Overview>('/api/v1/overview', {
    method: 'GET',
    ...(opts || {}),
  });
}

/** 按日聚合运行统计（days 后端钳制 [7,90]，默认 30） */
export async function getDailyStats(days = 30, opts?: V1RequestOpts) {
  return v1Request<V1DailyStat[]>(`/api/v1/stats/daily?days=${days}`, {
    method: 'GET',
    ...(opts || {}),
  });
}

// ─── Schedules ───

export async function listSchedules(opts?: V1RequestOpts) {
  return v1Request<V1Schedule[]>('/api/v1/schedules', {
    method: 'GET',
    ...(opts || {}),
  });
}

export async function getSchedulerStatus(opts?: V1RequestOpts) {
  return v1Request<V1SchedulerStatus>('/api/v1/schedules/status', {
    method: 'GET',
    ...(opts || {}),
  });
}

export async function createSchedule(
  data: {
    name: string;
    cron_expr: string;
    sync_type: string;
    forms?: string;
    enabled?: boolean;
  },
  opts?: V1RequestOpts,
) {
  return v1Request<V1Schedule>('/api/v1/schedules', {
    method: 'POST',
    data,
    ...(opts || {}),
  });
}

export async function updateSchedule(
  id: number,
  data: Partial<V1Schedule>,
  opts?: V1RequestOpts,
) {
  return v1Request<V1Schedule>(`/api/v1/schedules/${id}`, {
    method: 'PUT',
    data,
    ...(opts || {}),
  });
}

export async function deleteSchedule(id: number, opts?: V1RequestOpts) {
  return v1Request<unknown>(`/api/v1/schedules/${id}`, {
    method: 'DELETE',
    ...(opts || {}),
  });
}

export async function startScheduler(opts?: V1RequestOpts) {
  return v1Request<unknown>('/api/v1/scheduler/start', {
    method: 'POST',
    ...(opts || {}),
  });
}

export async function stopScheduler(opts?: V1RequestOpts) {
  return v1Request<unknown>('/api/v1/scheduler/stop', {
    method: 'POST',
    ...(opts || {}),
  });
}

export async function batchScheduleAction(
  data: { action: string; ids: number[] },
  opts?: V1RequestOpts,
) {
  return v1Request<unknown>('/api/v1/schedules/batch', {
    method: 'POST',
    data,
    ...(opts || {}),
  });
}

export async function retryFailedForms(runId: string, opts?: V1RequestOpts) {
  return v1Request<{ run_id: string }>(`/api/v1/runs/${runId}/retry-failed`, {
    method: 'POST',
    ...(opts || {}),
  });
}

// ─── Resources ───

export async function listForms() {
  return v1Request<V1Form[]>('/api/v1/forms', { method: 'GET' });
}

/**
 * 更新表单配置（启用状态 / form_id / field_keys / filter_string / field_map 等）。
 * （原因：此前 data 页裸调 request PUT，绕过信封解包与 ApiProblemError 归一化，
 *  错误文案中英文分叉；请求层统一收口）
 */
export async function updateForm(
  formName: string,
  data: Record<string, unknown>,
  opts?: V1RequestOpts,
) {
  return v1Request<V1Form>(`/api/v1/forms/${encodeURIComponent(formName)}`, {
    method: 'PUT',
    data,
    ...(opts || {}),
  });
}

export async function listDataSources() {
  return v1Request<V1DataSource[]>('/api/v1/datasources', { method: 'GET' });
}

// ─── System ───

export async function getDiagnostics() {
  return v1Request<V1Diagnostics>('/api/v1/system/diagnostics', {
    method: 'GET',
  });
}

export async function getSystemConfig() {
  return v1Request<V1SystemConfig>('/api/v1/system/config', { method: 'GET' });
}

export async function testConnections(opts?: V1RequestOpts) {
  return v1Request<unknown>('/api/v1/system/test-connections', {
    method: 'POST',
    ...(opts || {}),
  });
}

export async function getVersion() {
  return v1Request<{ version: string; build_time: string }>(
    '/api/v1/system/version',
    { method: 'GET' },
  );
}

export async function archiveSystem(daysToKeep: number, opts?: V1RequestOpts) {
  return v1Request<unknown>('/api/v1/system/archive', {
    method: 'POST',
    data: { days_to_keep: daysToKeep },
    ...(opts || {}),
  });
}

export interface ListLogsParams {
  level?: string;
  form_name?: string;
  days?: number;
  limit?: number;
}

export async function listLogs(params?: ListLogsParams) {
  return v1Request<{ logs: V1RunEvent[]; total: number }>('/api/v1/logs', {
    method: 'GET',
    params,
  });
}
