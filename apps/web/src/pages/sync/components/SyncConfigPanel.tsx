import {
  CheckOutlined,
  CloseOutlined,
  DatabaseOutlined,
  PlayCircleOutlined,
  StopOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useSearchParams } from '@umijs/max';
import { Alert, Button, Radio } from 'antd';
import React, { useEffect, useMemo, useState } from 'react';
import FormPicker from '@/components/FormPicker';
import Panel from '@/components/Panel';
import QueryState from '@/components/QueryState';
import type { V1Form } from '@/services/v1';
import type { SyncMode } from '../types';

const STORAGE_KEY = 'kingdee-sync-last-config';

const MODE_OPTIONS: {
  value: SyncMode;
  label: string;
  description: string;
  icon: React.ReactNode;
}[] = [
  {
    value: 'incremental',
    label: '增量同步',
    description: '仅拉取上次同步后的变更',
    icon: <ThunderboltOutlined />,
  },
  {
    value: 'full',
    label: '全量同步',
    description: '完整拉取并合并现有数据',
    icon: <DatabaseOutlined />,
  },
  // reset（清空后重拉）已从对外契约撤销：会清空目标数据、误操作代价高，
  // runs 端点已强制拦截 sync_type ∈ {incremental, full}
  // （原因：CONTEXT.md SyncType 公共契约收敛，2026-12-01 决策）
];

interface SyncConfigPanelProps {
  forms: V1Form[];
  formsLoading: boolean;
  /** 表单列表查询失败态（原因：B8——否则配置面板永久转圈） */
  formsIsError?: boolean;
  formsError?: unknown;
  formsRetry?: () => void;
  formsRetrying?: boolean;
  status: string;
  starting: boolean;
  stopping: boolean;
  onStart: (mode: SyncMode, selectedForms: string[]) => void;
  onStop: () => void;
}

const SyncConfigPanel: React.FC<SyncConfigPanelProps> = ({
  forms,
  formsLoading,
  formsIsError,
  formsError,
  formsRetry,
  formsRetrying,
  status,
  starting,
  stopping,
  onStart,
  onStop,
}) => {
  const [searchParams] = useSearchParams();
  const [mode, setMode] = useState<SyncMode>('incremental');
  const [selectedForms, setSelectedForms] = useState<string[]>([]);
  const [prefillDismissed, setPrefillDismissed] = useState(false);

  // ?forms= 预选清单（原因：监控/详情「重跑该表单」跳来时只静默勾选，
  // 用户容易没察觉；B5 补醒目横幅把「已预选 → 一键启动」做成闭环）
  const prefillForms = useMemo(() => {
    const raw = searchParams.get('forms');
    if (!raw) return [];
    return raw
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }, [searchParams]);

  const isRunning = status === 'running' || status === 'stopping';
  const controlsLocked = isRunning || starting;

  useEffect(() => {
    if (prefillForms.length > 0) {
      setSelectedForms(prefillForms);
      return;
    }
    try {
      const last = localStorage.getItem(STORAGE_KEY);
      if (last) {
        const config = JSON.parse(last);
        // 历史偏好可能是已撤销的 reset，回落增量（原因：reset 已撤出对外契约）
        if (config.mode === 'incremental' || config.mode === 'full') {
          setMode(config.mode);
        }
        if (Array.isArray(config.forms)) setSelectedForms(config.forms);
      }
    } catch {}
  }, [prefillForms]);

  const saveLastConfig = () => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ mode, forms: selectedForms }),
      );
    } catch {}
  };

  const handleStart = () => {
    saveLastConfig();
    onStart(mode, selectedForms);
  };

  return (
    <Panel
      title="同步配置"
      // 错误态让位 QueryState 展示（原因：B8——转圈会盖住失败现场）
      loading={formsLoading && !formsIsError}
      extra={
        <span
          className={`sync-config-state${isRunning ? ' is-active' : ''}`}
          aria-live="polite"
        >
          <span className="sync-config-state-dot" />
          {isRunning ? '配置已锁定' : '等待配置'}
        </span>
      }
    >
      <div className="sync-config-content">
        {prefillForms.length > 0 && !prefillDismissed && (
          <Alert
            type="info"
            showIcon
            className="sync-prefill-banner"
            message={
              <span>
                已按上游入口预选 <strong>{prefillForms.length}</strong>{' '}
                个表单，可直接启动本轮同步
              </span>
            }
            action={
              !isRunning && (
                <Button
                  type="primary"
                  size="small"
                  icon={<PlayCircleOutlined />}
                  loading={starting}
                  onClick={handleStart}
                >
                  立即同步
                </Button>
              )
            }
            onClose={() => setPrefillDismissed(true)}
            closeIcon={<CloseOutlined />}
          />
        )}
        <section
          className="sync-config-section"
          aria-labelledby="sync-mode-title"
        >
          <div className="sync-section-heading">
            <div>
              <span className="sync-section-eyebrow">01</span>
              <span id="sync-mode-title">同步模式</span>
            </div>
            <span>选择本次执行方式</span>
          </div>
          <Radio.Group
            value={mode}
            onChange={(event) => setMode(event.target.value)}
            disabled={controlsLocked}
            className="sync-mode-selector"
          >
            {MODE_OPTIONS.map((option) => (
              <Radio
                key={option.value}
                value={option.value}
                className={`sync-mode-option${mode === option.value ? ' is-selected' : ''}`}
              >
                <span className="sync-mode-option-icon">{option.icon}</span>
                <span className="sync-mode-option-copy">
                  <strong>{option.label}</strong>
                  <small>{option.description}</small>
                </span>
                <span className="sync-mode-option-check">
                  <CheckOutlined />
                </span>
              </Radio>
            ))}
          </Radio.Group>
        </section>

        <section
          className="sync-config-section"
          aria-labelledby="sync-forms-title"
        >
          <div className="sync-section-heading">
            <div>
              <span className="sync-section-eyebrow">02</span>
              <span id="sync-forms-title">同步范围</span>
            </div>
          </div>

          {/* B7 统一：分类归组/全选/已选计数/空选语义收敛到 FormPicker，
              与调度任务编辑抽屉共用同一实现（原因：曾两份近似拷贝漂移，
              「其他」分类行为两处不一致过）；B8：失败态可见可重试 */}
          <QueryState
            isError={formsIsError}
            error={formsError}
            onRetry={formsRetry}
            isRetrying={formsRetrying}
          >
            <FormPicker
              forms={forms}
              value={selectedForms}
              onChange={setSelectedForms}
              disabled={controlsLocked}
            />
          </QueryState>
        </section>

        <div className="sync-actions">
          <Button
            type="primary"
            icon={<PlayCircleOutlined />}
            size="large"
            disabled={controlsLocked}
            loading={starting}
            onClick={handleStart}
          >
            {isRunning ? '同步执行中' : '启动同步'}
          </Button>
          <Button
            danger
            icon={<StopOutlined />}
            size="large"
            disabled={!isRunning || stopping}
            loading={stopping}
            onClick={onStop}
          >
            停止
          </Button>
        </div>
      </div>
    </Panel>
  );
};

export default SyncConfigPanel;
