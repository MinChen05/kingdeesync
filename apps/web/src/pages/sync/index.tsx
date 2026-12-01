import { App } from 'antd';
import React, { useState } from 'react';
import PageHeader from '@/components/PageHeader';
import { errorMessage } from '@/utils/errorMessage';
import { startSyncNotice } from '@/utils/syncError';
import LastSyncSummary from './components/LastSyncSummary';
import SyncConfigPanel from './components/SyncConfigPanel';
import SyncLogViewer from './components/SyncLogViewer';
import SyncProgressPanel from './components/SyncProgressPanel';
import { useSyncPage } from './hooks';
import type { SyncMode } from './types';
import './sync.less';

const SyncPage: React.FC = () => {
  const { message } = App.useApp();
  const {
    forms,
    formsLoading,
    formsIsError,
    formsError,
    formsRetry,
    formsRetrying,
    status,
    logs,
    lastRun,
    lastRunLoading,
    startSync,
    starting,
    stopSync,
  } = useSyncPage();
  const [stopping, setStopping] = useState(false);

  const handleStart = async (mode: SyncMode, selectedForms: string[]) => {
    try {
      await startSync({
        sync_type: mode,
        forms: selectedForms.length > 0 ? selectedForms : undefined,
      });
      message.success('同步任务已启动');
    } catch (err) {
      // 409 双语义分流（排队守卫 vs 已有任务在跑）收敛到 startSyncNotice，
      // 与调度页「立即执行」共用（原因：B6——两处 if 链曾各写一份易漂移）
      const notice = startSyncNotice(err);
      if (notice.level === 'warning') message.warning(notice.text);
      else message.error(notice.text);
    }
  };

  const handleStop = async () => {
    setStopping(true);
    try {
      if (!status.run_id) {
        throw new Error('当前没有可停止的运行任务');
      }
      await stopSync(status.run_id);
      message.info('已请求停止同步');
    } catch (err) {
      message.error(errorMessage(err) || '停止同步失败');
    } finally {
      setStopping(false);
    }
  };

  return (
    <div className="page-stack sync-page">
      <PageHeader
        title="同步管理"
        description="配置同步范围，跟踪执行进度与运行日志"
      />
      <LastSyncSummary run={lastRun} loading={lastRunLoading} />
      <div className="sync-workspace">
        <SyncConfigPanel
          forms={forms}
          formsLoading={formsLoading}
          formsIsError={formsIsError}
          formsError={formsError}
          formsRetry={formsRetry}
          formsRetrying={formsRetrying}
          status={status.status}
          starting={starting}
          stopping={stopping}
          onStart={handleStart}
          onStop={handleStop}
        />
        <div className="sync-runtime">
          <SyncProgressPanel status={status} />
          {/* key 绑定 run_id：切换运行实例时组件重挂载，清空水位/跟随态
              自然归零（原因：B5 真清空为组件内状态，跨 run 不应残留） */}
          <SyncLogViewer key={status.run_id || 'idle'} logs={logs} />
        </div>
      </div>
    </div>
  );
};

export default SyncPage;
