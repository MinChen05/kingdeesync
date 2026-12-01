import React from 'react';
import PageHeader from '@/components/PageHeader';
import JobTable from './components/JobTable';
import SchedulerControl from './components/SchedulerControl';
import { useSchedule } from './hooks';
import './schedule.less';

/**
 * 任务调度页（B6 重构）：数据获取、写操作与弹错全部收敛在 useSchedule，
 * 页面层只做布局（原因：旧版此处有 5 个同构 try/catch+toast handler，
 * JobTable 内又有第二层 catch，弹错责任分散且文案漂移）。
 */
const SchedulePage: React.FC = () => {
  const {
    status,
    jobs,
    loading,
    jobsError,
    jobsIsError,
    jobsRetry,
    jobsRetrying,
    startScheduler,
    starting,
    stopScheduler,
    stopping,
    createJob,
    creating,
    updateJob,
    updating,
    deleteJob,
    deletingId,
    batchAction,
    batchActioning,
    runJobNow,
    runningId,
  } = useSchedule();

  const enabledCount = jobs.filter((job) => job.enabled).length;

  return (
    <div className="page-stack schedule-page">
      <PageHeader
        title="任务调度"
        description="管理自动同步计划，掌握启停状态与下一次执行时间"
      />
      <SchedulerControl
        enabled={status.enabled}
        jobCount={jobs.length}
        enabledCount={enabledCount}
        onStart={startScheduler}
        onStop={stopScheduler}
        starting={starting}
        stopping={stopping}
      />
      <JobTable
        jobs={jobs}
        loading={loading}
        jobsIsError={jobsIsError}
        jobsError={jobsError}
        jobsRetry={jobsRetry}
        jobsRetrying={jobsRetrying}
        onCreate={createJob}
        onUpdate={updateJob}
        onDelete={deleteJob}
        creating={creating}
        updating={updating}
        deletingId={deletingId}
        onBatchAction={batchAction}
        batchActioning={batchActioning}
        runJobNow={runJobNow}
        runningId={runningId}
      />
    </div>
  );
};

export default SchedulePage;
