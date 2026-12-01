import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { V1Form } from '@/services/v1';
import {
  getDiagnostics,
  listForms,
  updateForm as updateFormV1,
} from '@/services/v1';
import type { DiagInfo, FormItem, FormStat } from './types';

/**
 * data 页面数据 Hook — v1 版。
 *
 * 使用 v1 API 获取表单列表和诊断信息。
 * 表单统计从 V1Form 自带字段获取（record_count / error_count）。
 */
export function useDataPage() {
  const queryClient = useQueryClient();

  // 表单列表（v1）
  const formsReq = useQuery({
    queryKey: ['v1', 'forms'],
    queryFn: listForms,
  });
  const allForms: FormItem[] = (formsReq.data ?? []).map(toFormItem);

  // 诊断信息（v1）
  const diagReq = useQuery({
    queryKey: ['v1', 'diagnostics'],
    queryFn: getDiagnostics,
  });
  const diagInfo: DiagInfo = {
    kingdee_api: diagReq.data?.kingdee_api,
    database: diagReq.data?.database,
  };

  // 表单统计 — 从 V1Form 自带字段构建
  const statsMap = new Map<string, FormStat>(
    allForms.map((f) => [
      f.form_name,
      {
        form_name: f.form_name,
        failed_records: f.error_count ?? 0,
        total_runs: 0,
      },
    ]),
  );

  // 更新表单启用状态
  // 收进 services/v1.updateForm：统一信封解包与 ApiProblemError 归一化，错误文案
  // 不再中英文分叉；skipErrorHandler：本路径消费方（FormsManager 单个/批量、
  // FormConfigDrawer）均自行 catch 弹错，批量场景全局弹错会形成 toast 风暴
  // （原因：2026-12 审阅请求层一致性 + 聚合操作单一反馈）
  const updateReq = useMutation({
    mutationFn: ({
      formName,
      enabled,
    }: {
      formName: string;
      enabled: boolean;
    }) => updateFormV1(formName, { enabled }, { skipErrorHandler: true }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['v1', 'forms'] });
    },
  });

  // 更新表单配置（FormID, FieldKeys, FilterString, FieldMap）
  const updateConfigReq = useMutation({
    mutationFn: ({
      formName,
      data,
    }: {
      formName: string;
      data: Partial<FormItem>;
    }) => updateFormV1(formName, { ...data }, { skipErrorHandler: true }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['v1', 'forms'] });
    },
  });

  return {
    allForms,
    formsLoading: formsReq.isPending,
    // B8：表单列表失败态透传（后端故障此前表现为空分组假象）
    formsIsError: formsReq.isError,
    formsError: formsReq.error,
    formsRetry: formsReq.refetch,
    formsRetrying: formsReq.isFetching,
    diagInfo,
    diagLoading: diagReq.isPending,
    statsMap,
    updateForm: (formName: string, enabled: boolean) =>
      updateReq.mutateAsync({ formName, enabled }),
    // 行级 loading：仅被操作行的 Switch 转圈（原因：全局 updating 让整表开关
    // 集体假转圈，2026-12 审阅 F 项）
    updatingFormName: updateReq.isPending
      ? (updateReq.variables?.formName ?? null)
      : null,
    updateFormConfig: (formName: string, data: Partial<FormItem>) =>
      updateConfigReq.mutateAsync({ formName, data }),
    updatingConfig: updateConfigReq.isPending,
    refreshForms: formsReq.refetch,
  };
}

/** V1Form → FormItem 转换 */
function toFormItem(v1: V1Form): FormItem {
  return {
    form_name: v1.form_name,
    enabled: v1.enabled,
    last_sync_time: v1.last_sync_time,
    last_status: v1.last_status,
    record_count: v1.record_count,
    error_count: v1.error_count,
    form_id: v1.form_id,
    field_keys: v1.field_keys,
    filter_string: v1.filter_string,
    field_map: v1.field_map,
  };
}
