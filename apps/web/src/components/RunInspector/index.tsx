import { ExportOutlined } from '@ant-design/icons';
import { useNavigate } from '@umijs/max';
import { Button, Drawer, Typography } from 'antd';
import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from 'react';
import QueryState from '@/components/QueryState';
import {
  RetryFormsButton,
  RunDetailContent,
} from '@/components/RunDetail/RunDetailContent';
import { useRunDetail } from '@/components/RunDetail/useRunDetail';

const { Text } = Typography;

interface RunInspectorCtx {
  openRunId: string | null;
  open: (runId: string) => void;
  close: () => void;
}

const Ctx = createContext<RunInspectorCtx | null>(null);

/** 打开/关闭全局运行检视面板（挂在 AppContent，任何组件可调用） */
export function useRunInspector(): RunInspectorCtx {
  const ctx = useContext(Ctx);
  if (!ctx) {
    throw new Error('useRunInspector 必须在 RunInspectorProvider 内使用');
  }
  return ctx;
}

const InspectorBody: React.FC<{
  runId: string;
  onOpenFullPage: () => void;
}> = ({ runId, onOpenFullPage }) => {
  const { detailReq, detail, dotColor, retryReq, canRetry } =
    useRunDetail(runId);
  return (
    <>
      <div className="inspector-head">
        <span className="inspector-title">
          <span
            className="monitor-status-dot"
            style={{ backgroundColor: dotColor }}
            aria-hidden="true"
          />
          <span>运行检视</span>
        </span>
        <Text code className="inspector-runid">
          {runId}
        </Text>
        <div className="inspector-actions">
          {detail && (
            <RetryFormsButton
              detail={detail}
              canRetry={canRetry}
              retrying={retryReq.isPending}
              onRetry={() => retryReq.mutate(detail.run_id)}
            />
          )}
          <Button
            type="text"
            size="small"
            icon={<ExportOutlined />}
            onClick={onOpenFullPage}
          >
            完整页面
          </Button>
        </div>
      </div>
      <QueryState
        isPending={detailReq.isPending}
        isError={detailReq.isError}
        error={detailReq.error}
        onRetry={() => detailReq.refetch()}
        isRetrying={detailReq.isFetching}
        isEmpty={!detail}
        emptyText="未找到运行详情"
        skeletonRows={5}
      >
        {detail ? <RunDetailContent detail={detail} compact /> : null}
      </QueryState>
    </>
  );
};

/**
 * 全局运行检视面板（SYNC DECK V3 签名件）。
 *
 * 右侧 400px Drawer + Context 全局单例：脉冲流 tick / 列表行 / 概览最近运行
 * 点击都开这里，排障不跳页（架构决策：与 /runs/:runId 路由页「内容共组件、
 * 双入口」——面板内「完整页面」跳深链，收藏/后退语义仍归路由页）。
 *
 * ESC 关闭由 antd Drawer keyboard 默认能力提供（原因：面板为顶层浮层，
 * 天然优先于页面级快捷键）。
 */
export const RunInspectorProvider: React.FC<{
  children: React.ReactNode;
}> = ({ children }) => {
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const navigate = useNavigate();

  const open = useCallback((runId: string) => setOpenRunId(runId), []);
  const close = useCallback(() => setOpenRunId(null), []);
  const value = useMemo(
    () => ({ openRunId, open, close }),
    [openRunId, open, close],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      <Drawer
        className="run-inspector"
        placement="right"
        // antd 6.5：width 已废弃，size 支持自定义数值（原因：消除运行时警告）
        size={400}
        open={!!openRunId}
        onClose={close}
        closable={false}
        title={null}
        styles={{ body: { padding: '14px 16px 24px' } }}
      >
        {openRunId && (
          <InspectorBody
            runId={openRunId}
            onOpenFullPage={() => {
              navigate(`/runs/${openRunId}`);
              close();
            }}
          />
        )}
      </Drawer>
    </Ctx.Provider>
  );
};
