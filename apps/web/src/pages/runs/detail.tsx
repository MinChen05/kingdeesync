import { RollbackOutlined } from '@ant-design/icons';
import { useNavigate, useParams } from '@umijs/max';
import { Button, Typography } from 'antd';
import React from 'react';
import PageHeader from '@/components/PageHeader';
import QueryState from '@/components/QueryState';
import {
  RetryFormsButton,
  RunDetailContent,
} from '@/components/RunDetail/RunDetailContent';
import { useRunDetail } from '@/components/RunDetail/useRunDetail';

const { Text } = Typography;

/**
 * 运行详情路由页（/runs/:runId）。
 *
 * 由 RunDetailDrawer 升级而来（原因：抽屉无深链、概览跳转丢 run_id，
 * 排障主链「发现失败 → 定位运行 → 一键重试」在“定位”一环断裂；
 * 路由页可收藏、可前进后退、可从任意页直达）。
 *
 * C2 起取数/重试逻辑收进 useRunDetail，内容体收进 RunDetailContent，
 * 与全局 Inspector 面板「内容共组件、双入口」（面板内可跳本页，深链保留）。
 */
const RunDetailPage: React.FC = () => {
  const { runId } = useParams<{ runId: string }>();
  const navigate = useNavigate();
  const { detailReq, detail, dotColor, retryReq, canRetry } =
    useRunDetail(runId);

  return (
    <div className="page-stack monitor-page">
      <PageHeader
        title={
          <span className="monitor-drawer-title">
            <span
              className="monitor-status-dot"
              style={{ backgroundColor: dotColor }}
              aria-hidden="true"
            />
            <span>运行详情</span>
            {runId && <Text code>{runId}</Text>}
          </span>
        }
        description="单次同步运行的完整钻取视图：摘要、表单明细、事件时间线与错误列表"
        extra={
          <>
            {detail && (
              <RetryFormsButton
                detail={detail}
                canRetry={canRetry}
                retrying={retryReq.isPending}
                onRetry={() => retryReq.mutate(detail.run_id)}
              />
            )}
            <Button
              icon={<RollbackOutlined />}
              onClick={() => navigate('/runs')}
            >
              返回运行记录
            </Button>
          </>
        }
      />
      {/* B8：QueryState 收口三态——此前取数失败与「未找到」都落 Empty，
          后端故障被伪装成无数据（原因：error 优先于 empty 的判定统一收口） */}
      <QueryState
        isPending={detailReq.isPending}
        isError={detailReq.isError}
        error={detailReq.error}
        onRetry={() => detailReq.refetch()}
        isRetrying={detailReq.isFetching}
        isEmpty={!detail}
        emptyText="未找到运行详情"
        skeletonRows={6}
      >
        {/* children 会被 eager 求值，undefined 时传 null 保类型收窄
            （QueryState 的 isEmpty/isPending 分支本就保证 ready 才有 detail） */}
        {detail ? <RunDetailContent detail={detail} /> : null}
      </QueryState>
    </div>
  );
};

export default RunDetailPage;
