import {
  CheckCircleFilled,
  PlayCircleOutlined,
  SyncOutlined,
  WarningFilled,
} from '@ant-design/icons';
import { App, Button } from 'antd';
import React, { useState } from 'react';
import { createRun } from '@/services/v1';
import { errorMessage } from '@/utils/errorMessage';
import { formatDuration } from '@/utils/format';
import type { SyncStatusInfo, TodayStats } from '../hooks';

interface HeroStatusProps {
  today: TodayStats;
  status: SyncStatusInfo;
  /** 概览聚合取数失败：状态与指标皆不可信，不得显示绿色「运行正常」（原因：B9 走查发现的假健康矛盾） */
  queryFailed?: boolean;
  onSynced: () => void;
}

type HeroState = 'syncing' | 'healthy' | 'warning' | 'unknown';

const STATE_META: Record<
  HeroState,
  { label: string; desc: string; icon: React.ReactNode }
> = {
  syncing: {
    label: '正在同步数据',
    desc: '数据正从金蝶云星空写入 SQL Server，请稍候',
    icon: <SyncOutlined spin />,
  },
  healthy: {
    label: '同步服务运行正常',
    desc: '数据链路连接稳定，所有同步服务均已就绪',
    icon: <CheckCircleFilled />,
  },
  warning: {
    label: '发现需要关注的异常',
    desc: '今日存在失败运行，建议前往监控分析查看详情',
    icon: <WarningFilled />,
  },
  unknown: {
    label: '同步状态获取失败',
    desc: '概览数据暂时无法读取，以下指标可能不完整，请重试或检查后端服务',
    icon: <WarningFilled />,
  },
};

const HeroStatus: React.FC<HeroStatusProps> = ({
  today,
  status,
  queryFailed,
  onSynced,
}) => {
  const { message } = App.useApp();
  const [starting, setStarting] = useState(false);

  const state: HeroState = queryFailed
    ? 'unknown'
    : status.status === 'running'
      ? 'syncing'
      : (today.fail_count || 0) > 0
        ? 'warning'
        : 'healthy';
  const meta = STATE_META[state];

  const handleStart = async () => {
    setStarting(true);
    try {
      // skipErrorHandler + 本地弹真实错误（原因：全局弹一条泛化文案后本地再弹
      // 「启动同步失败」是双重弹错且吞掉原始原因，409 排队守卫场景尤其需要原文）
      await createRun({ sync_type: 'incremental' }, { skipErrorHandler: true });
      message.success('同步已启动');
      onSynced();
    } catch (err) {
      message.error(errorMessage(err) || '启动同步失败');
    } finally {
      setStarting(false);
    }
  };

  return (
    <section className={`overview-hero overview-hero--${state}`}>
      {/* 呼吸光环信标（原型 hero .beacon：三 ring 错相扩散 + 内核状态图标；
          纯装饰 aria-hidden，语义仍由标题文案承载） */}
      <div className="overview-beacon" aria-hidden="true">
        <i />
        <i />
        <i />
        <b>{meta.icon}</b>
      </div>
      <div className="overview-hero-copy">
        <div className="overview-hero-kicker">
          <span className="status-pulse" />
          同步服务实时状态
        </div>
        <div className="overview-hero-title">
          <span>{meta.icon}</span>
          {meta.label}
        </div>
        <p className="overview-hero-description">{meta.desc}</p>
        <div className="overview-hero-meta">
          <span>上次同步</span>
          <strong>
            {queryFailed ? '—' : today.last_sync_time || '暂无记录'}
          </strong>
        </div>
      </div>

      <div className="overview-hero-action">
        {state === 'syncing' ? (
          <div>
            <div className="hero-progress-label">
              <span>
                <SyncOutlined spin style={{ marginRight: 7 }} />
                {status.current_form || '同步进行中'}
              </span>
              {/* v1 overview 不提供实时进度，恒 0% 的进度条是假数据（原因：2026-12
                  审阅 F 项）；宁可显示「已运行时长」也不画永远不动的百分比 */}
              <strong>
                已运行 {formatDuration(status.elapsed_seconds || 0)}
              </strong>
            </div>
          </div>
        ) : (
          <Button
            size="large"
            icon={<PlayCircleOutlined />}
            loading={starting}
            onClick={handleStart}
            block
          >
            立即增量同步
          </Button>
        )}
      </div>
    </section>
  );
};

export default HeroStatus;
