import {
  CalendarOutlined,
  CheckCircleOutlined,
  CloseOutlined,
  DeleteOutlined,
  EditOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import {
  Button,
  Input,
  Popconfirm,
  Segmented,
  Table,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import React, { useMemo, useState } from 'react';
import Panel from '@/components/Panel';
import QueryState from '@/components/QueryState';
import { formatCron } from '../cron';
import type { ScheduleJob, ScheduleJobSubmit } from '../types';
import { parseForms } from '../types';
import JobEditDrawer from './JobEditDrawer';

const { Text } = Typography;

interface JobTableProps {
  jobs: ScheduleJob[];
  loading: boolean;
  /** 列表查询失败态（原因：B8——后端故障此前表现为空表格假象） */
  jobsIsError?: boolean;
  jobsError?: unknown;
  jobsRetry?: () => void;
  jobsRetrying?: boolean;
  onCreate: (job: ScheduleJobSubmit) => Promise<unknown>;
  onUpdate: (id: number, job: ScheduleJobSubmit) => Promise<unknown>;
  onDelete: (id: number) => Promise<unknown>;
  creating: boolean;
  updating: boolean;
  /** 正在删除的任务 id，仅该行按钮转圈（原因：全局标志会让所有行假转圈） */
  deletingId: number | null;
  onBatchAction: (
    action: 'enable' | 'disable' | 'delete',
    ids: number[],
  ) => Promise<void>;
  batchActioning: boolean;
  /** 立即执行该任务的同步配置（原因：B6 闭环，验证配置不必切去同步页） */
  runJobNow: (job: ScheduleJob) => Promise<unknown>;
  runningId: number | null;
}

type StatusFilter = 'all' | 'enabled' | 'disabled';

const isDefaultJob = (name: string) => name === 'default_incremental';

const JobTable: React.FC<JobTableProps> = ({
  jobs,
  loading,
  jobsIsError,
  jobsError,
  jobsRetry,
  jobsRetrying,
  onCreate,
  onUpdate,
  onDelete,
  creating,
  updating,
  deletingId,
  onBatchAction,
  batchActioning,
  runJobNow,
  runningId,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [editingJob, setEditingJob] = useState<ScheduleJob | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  const filteredJobs = useMemo(
    () =>
      jobs.filter((job) => {
        if (statusFilter === 'enabled' && !job.enabled) return false;
        if (statusFilter === 'disabled' && job.enabled) return false;
        if (!search) return true;
        const keyword = search.toLowerCase();
        const forms = parseForms(job.forms).join(' ');
        return (
          job.name.toLowerCase().includes(keyword) ||
          forms.toLowerCase().includes(keyword) ||
          formatCron(job.cron_expr).toLowerCase().includes(keyword)
        );
      }),
    [jobs, search, statusFilter],
  );

  const openEditor = (job: ScheduleJob | null) => {
    setEditingJob(job);
    setDrawerVisible(true);
  };

  // 编辑提交只关心「成功则关抽屉」；成功/失败 toast 已下沉 useSchedule
  // （原因：B6 弹错责任单点化）
  const handleSubmit = async (data: ScheduleJobSubmit) => {
    try {
      if (editingJob) {
        await onUpdate(editingJob.id, data);
      } else {
        await onCreate(data);
      }
      setDrawerVisible(false);
      setEditingJob(null);
    } catch {}
  };

  const runBatch = async (action: 'enable' | 'disable' | 'delete') => {
    if (selectedIds.length === 0) return;
    try {
      await onBatchAction(action, selectedIds);
      setSelectedIds([]);
    } catch {}
  };

  const columns: ColumnsType<ScheduleJob> = [
    {
      title: '任务',
      dataIndex: 'name',
      key: 'name',
      render: (_: string, job) => (
        <div className="schedule-cell-name">
          <span
            className={`schedule-job-state${job.enabled ? ' is-enabled' : ''}`}
          />
          <Button
            type="link"
            className="schedule-cell-name__text"
            onClick={() => openEditor(job)}
          >
            {job.name}
          </Button>
          {isDefaultJob(job.name) && (
            <span className="schedule-job-badge is-default">默认</span>
          )}
          <span
            className={`schedule-job-badge${job.enabled ? ' is-enabled' : ' is-disabled'}`}
          >
            {job.enabled ? '已启用' : '已停用'}
          </span>
        </div>
      ),
    },
    {
      title: '类型',
      dataIndex: 'sync_type',
      key: 'sync_type',
      width: 90,
      render: (v: string) => (
        <span className={`schedule-job-badge is-${v}`}>
          {v === 'incremental' ? '增量同步' : '全量同步'}
        </span>
      ),
    },
    {
      title: '执行频率',
      dataIndex: 'cron_expr',
      key: 'cron_expr',
      width: 170,
      render: (v: string) => (
        <Text style={{ fontSize: 13 }} title={v}>
          {formatCron(v)}
        </Text>
      ),
    },
    {
      title: '下一次执行',
      dataIndex: 'next_run_at',
      key: 'next_run_at',
      width: 165,
      render: (v: string) => (
        <Text style={{ fontSize: 13 }}>{v || '暂未安排'}</Text>
      ),
    },
    {
      title: '同步范围',
      dataIndex: 'forms',
      key: 'forms',
      render: (v: string) => {
        const jobForms = parseForms(v);
        if (jobForms.length === 0) {
          return <span className="schedule-form-chip">全部已启用表单</span>;
        }
        return (
          <span className="schedule-cell-forms">
            {jobForms.slice(0, 2).map((form) => (
              <span key={form} className="schedule-form-chip">
                {form}
              </span>
            ))}
            {jobForms.length > 2 && (
              <span className="schedule-form-more" title={jobForms.join('、')}>
                +{jobForms.length - 2}
              </span>
            )}
          </span>
        );
      },
    },
    {
      title: '上次执行',
      key: 'last_run',
      width: 190,
      render: (_: unknown, job) =>
        job.last_run_at || job.last_status ? (
          <span className="schedule-cell-last">
            <span>{job.last_run_at || '-'}</span>
            {job.last_status && (
              <span
                className={`schedule-cell-last__status is-${job.last_status}`}
              >
                {job.last_status === 'success' && <CheckCircleOutlined />}
                {job.last_status}
              </span>
            )}
          </span>
        ) : (
          <Text type="secondary">-</Text>
        ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 130,
      render: (_: unknown, job) => (
        <span className="schedule-cell-actions">
          <Tooltip title="按此配置立即执行一轮同步">
            <Button
              type="text"
              size="small"
              aria-label={`立即执行 ${job.name}`}
              icon={<ThunderboltOutlined />}
              loading={runningId === job.id}
              onClick={() => {
                runJobNow(job).catch(() => {});
              }}
            />
          </Tooltip>
          <Tooltip title="编辑任务">
            <Button
              type="text"
              size="small"
              aria-label={`编辑 ${job.name}`}
              icon={<EditOutlined />}
              onClick={() => openEditor(job)}
            />
          </Tooltip>
          {!isDefaultJob(job.name) && (
            <Popconfirm
              title="确定删除该定时任务？"
              description="删除后不可恢复。"
              onConfirm={() => {
                onDelete(job.id).catch(() => {});
              }}
              okText="删除"
              cancelText="取消"
            >
              <Tooltip title="删除任务">
                <Button
                  type="text"
                  size="small"
                  danger
                  aria-label={`删除 ${job.name}`}
                  icon={<DeleteOutlined />}
                  loading={deletingId === job.id}
                />
              </Tooltip>
            </Popconfirm>
          )}
        </span>
      ),
    },
  ];

  return (
    <>
      <Panel
        title={
          <span className="schedule-list-title">
            定时任务
            <span>
              {filteredJobs.length} / {jobs.length}
            </span>
          </span>
        }
        // 错误态让位 QueryState 展示（原因：B8——转圈会盖住失败现场）
        loading={loading && !jobsIsError}
        extra={
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => openEditor(null)}
            loading={creating && !drawerVisible}
          >
            新建任务
          </Button>
        }
      >
        <div className="schedule-jobs-content">
          <div className="filter-toolbar schedule-filter-toolbar">
            <Input
              placeholder="搜索任务、表单或执行频率"
              prefix={<CalendarOutlined />}
              allowClear
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="schedule-search"
              aria-label="搜索定时任务"
            />
            <Segmented
              value={statusFilter}
              onChange={(value) => setStatusFilter(value as StatusFilter)}
              options={[
                { label: `全部 ${jobs.length}`, value: 'all' },
                {
                  label: `已启用 ${jobs.filter((job) => job.enabled).length}`,
                  value: 'enabled',
                },
                {
                  label: `已停用 ${jobs.filter((job) => !job.enabled).length}`,
                  value: 'disabled',
                },
              ]}
            />
          </div>

          <div
            className={`schedule-batch-bar${selectedIds.length > 0 ? ' has-selection' : ''}`}
            aria-live="polite"
          >
            {selectedIds.length > 0 ? (
              <>
                <span>
                  已选择 <strong>{selectedIds.length}</strong> 个任务
                </span>
                <div>
                  <Button
                    size="small"
                    icon={<PlayCircleOutlined />}
                    onClick={() => runBatch('enable')}
                    loading={batchActioning}
                  >
                    启用
                  </Button>
                  <Popconfirm
                    title={`确定禁用选中的 ${selectedIds.length} 个任务？`}
                    description="禁用后这些任务将不再按计划自动触发。"
                    onConfirm={() => runBatch('disable')}
                    okText="禁用"
                    cancelText="取消"
                  >
                    <Button
                      size="small"
                      icon={<PauseCircleOutlined />}
                      loading={batchActioning}
                    >
                      禁用
                    </Button>
                  </Popconfirm>
                  <Popconfirm
                    title={`确定删除选中的 ${selectedIds.length} 个任务？`}
                    description="删除后不可恢复，请确认这些任务不再需要。"
                    onConfirm={() => runBatch('delete')}
                    okText="删除"
                    cancelText="取消"
                  >
                    <Button
                      size="small"
                      danger
                      icon={<DeleteOutlined />}
                      loading={batchActioning}
                    >
                      删除
                    </Button>
                  </Popconfirm>
                  <Tooltip title="清除选择">
                    <Button
                      size="small"
                      type="text"
                      aria-label="清除选择"
                      icon={<CloseOutlined />}
                      onClick={() => setSelectedIds([])}
                    />
                  </Tooltip>
                </div>
              </>
            ) : (
              <span className="schedule-batch-hint">
                勾选任务后可批量启用、禁用或删除
              </span>
            )}
          </div>

          {/* B8：列表取数失败展示错误+重试，不再静默空表 */}
          <QueryState
            isError={jobsIsError}
            error={jobsError}
            onRetry={jobsRetry}
            isRetrying={jobsRetrying}
          >
            <Table
              className="interactive-list schedule-job-table"
              columns={columns}
              dataSource={filteredJobs}
              rowKey="id"
              size="middle"
              pagination={false}
              scroll={{ x: 960 }}
              rowSelection={{
                selectedRowKeys: selectedIds,
                onChange: (keys) => setSelectedIds(keys as number[]),
              }}
              onRow={(job) => ({
                'aria-label': `定时任务 ${job.name}`,
              })}
              locale={{
                emptyText: (
                  <div className="schedule-empty">
                    <CalendarOutlined />
                    <strong>
                      {search || statusFilter !== 'all'
                        ? '没有匹配的任务'
                        : '暂无定时任务'}
                    </strong>
                    <span>
                      {search || statusFilter !== 'all'
                        ? '尝试调整搜索关键词或状态筛选'
                        : '新建任务后，即可按计划自动执行数据同步'}
                    </span>
                    {!search && statusFilter === 'all' && (
                      <Button
                        type="primary"
                        ghost
                        icon={<PlusOutlined />}
                        onClick={() => openEditor(null)}
                      >
                        新建第一个任务
                      </Button>
                    )}
                  </div>
                ),
              }}
            />
          </QueryState>
        </div>
      </Panel>

      <JobEditDrawer
        visible={drawerVisible}
        job={editingJob}
        allJobs={jobs}
        onSubmit={handleSubmit}
        onCancel={() => {
          setDrawerVisible(false);
          setEditingJob(null);
        }}
        submitting={editingJob ? updating : creating}
      />
    </>
  );
};

export default JobTable;
