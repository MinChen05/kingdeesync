import { ApiProblemError } from '@/services/v1';
import { errorMessage } from '@/utils/errorMessage';

/**
 * 目标库内存授予排队守卫命中时，v1 写路径（手动触发 / 失败重试）返回的 409 错误码。
 * （原因：该 409 与"已有任务在跑"等待方向不同——前者需等外部报表作业释放授予，
 *  见 docs/adr/0007 排队守卫；混用文案会把排障引向错误一侧）
 */
export const TARGET_DB_GRANT_QUEUE_BUSY = 'TARGET_DB_GRANT_QUEUE_BUSY';

/** 判定错误是否为排队守卫拦截。 */
export function isGrantQueueBusyError(err: unknown): boolean {
  return (
    err instanceof ApiProblemError &&
    err.status === 409 &&
    err.code === TARGET_DB_GRANT_QUEUE_BUSY
  );
}

/**
 * 取排队守卫拦截的服务端提示（含实际排队时长与阈值）；
 * 服务端未给出 message 时回退调用方兜底文案。
 */
export function grantQueueMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiProblemError) {
    const msg = err.message?.trim();
    if (msg) return msg;
  }
  return fallback;
}

export type StartSyncNotice =
  | { level: 'warning'; text: string }
  | { level: 'error'; text: string };

/**
 * 启动同步（手动触发 / 调度「立即执行」）失败的统一分流文案。
 * 409 有两种语义：已有任务在跑 / 目标库内存授予排队守卫拦截，等待方向
 * 完全不同（原因：2026-12 审阅「谁 catch 谁弹错」+ docs/adr/0007 排队守卫；
 * sync 页与 schedule 页共用，避免两处各写一份 if 链漂移）。
 */
export function startSyncNotice(err: unknown): StartSyncNotice {
  if (isGrantQueueBusyError(err)) {
    return {
      level: 'warning',
      text: grantQueueMessage(err, '目标库内存授予排队拥堵，本轮已拦截'),
    };
  }
  if (err instanceof ApiProblemError && err.status === 409) {
    return { level: 'warning', text: '已有同步任务正在运行，请稍后再试' };
  }
  // 通用错误保持 errorMessage 口径（非 v1 结构化错误也要展示原始 message，
  // 原因：sync/index.test 契约——「服务不可用」这类 Error.message 必须原样弹出）
  return {
    level: 'error',
    text: errorMessage(err).trim() || '启动同步失败',
  };
}
