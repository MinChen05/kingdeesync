import type { SyncStatus } from '@/services/generated-api';
import type { V1SyncStatus } from '@/services/v1';

/** 表单级统计 — 与 v1 getSyncStatus 返回体同源（原因：B5 请求层收口后，
 *  类型也从 v1 DTO 派生，避免 generated-api 旧形状与实际响应漂移） */
export type FormStat = NonNullable<V1SyncStatus['form_stats']>[number];

/**
 * 同步模式 — 用户可发起的对外口径仅两种（与后端 runs/schedules 端点校验一致，
 * 原因：CONTEXT.md SyncType 公共契约；generated-api 的 SyncType 含 reset 仅用于
 * 解读历史运行数据，不再作为发起入口的类型）。
 */
export type SyncMode = 'incremental' | 'full';

/** 表单信息 */
export interface FormItem {
  form_name: string;
  enabled: boolean;
}

/** 同步状态（含 idle 兼容值） */
export interface SyncStatusInfo {
  run_id: string;
  status: SyncStatus | 'idle';
  message: string;
  progress: number;
  current_form: string;
  elapsed_seconds: number;
  form_stats: FormStat[];
}
