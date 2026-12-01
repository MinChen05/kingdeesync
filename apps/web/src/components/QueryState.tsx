import { ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Empty, Skeleton } from 'antd';
import React from 'react';
import { errorMessage } from '@/utils/errorMessage';

export interface QueryStateProps {
  /** 首载中（useQuery isPending） */
  isPending?: boolean;
  /** 查询失败（useQuery isError）——优先于 loading 展示 */
  isError?: boolean;
  /** 原始错误对象，经 errorMessage 提取可读文案 */
  error?: unknown;
  /** 重试回调（一般是 query.refetch），提供则错误态展示重试按钮 */
  onRetry?: () => void;
  /** 重试进行中（isFetching），按钮转圈防重复点击 */
  isRetrying?: boolean;
  /** 数据为空判定（调用方按列表长度等给出） */
  isEmpty?: boolean;
  emptyText?: React.ReactNode;
  /** 骨架屏行数 */
  skeletonRows?: number;
  children: React.ReactNode;
}

/**
 * 查询三态包装器 — loading 骨架 / error+重试 / empty / 内容。
 *
 * （原因：B8 全局反馈层——此前所有页面只消费 useQuery.data，后端不可用时
 * 列表静默为空，「挂了」与「没数据」不可区分；v1 全局 errorHandler 只弹
 * 一次性 toast，落地区域仍是空白面板。统一在本组件收口，各页不再各写分支）
 *
 * 优先级：error > loading > empty > children。error 优先于 loading 是防止
 * refetch 失败时 isFetching 遮罩吞掉错误现场。
 */
const QueryState: React.FC<QueryStateProps> = ({
  isPending,
  isError,
  error,
  onRetry,
  isRetrying,
  isEmpty,
  emptyText = '暂无数据',
  skeletonRows = 4,
  children,
}) => {
  if (isError) {
    return (
      <Alert
        type="error"
        showIcon
        className="query-state-error"
        message="数据加载失败"
        description={
          errorMessage(error) || '后端服务暂时不可用，请检查服务状态后重试'
        }
        action={
          onRetry && (
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={Boolean(isRetrying)}
              onClick={onRetry}
            >
              重试
            </Button>
          )
        }
      />
    );
  }
  if (isPending) {
    return <Skeleton active paragraph={{ rows: skeletonRows }} />;
  }
  if (isEmpty) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={emptyText}
        className="query-state-empty"
      />
    );
  }
  return <>{children}</>;
};

export default QueryState;
