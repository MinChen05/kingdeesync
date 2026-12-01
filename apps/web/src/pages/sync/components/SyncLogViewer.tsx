import {
  ArrowDownOutlined,
  ClearOutlined,
  CopyOutlined,
  FileTextOutlined,
} from '@ant-design/icons';
import { App, Button, Space, Tooltip, Typography } from 'antd';
import React, { useEffect, useRef, useState } from 'react';
import Panel from '@/components/Panel';
import type { V1RunEvent } from '@/services/v1';

const { Text } = Typography;

interface SyncLogViewerProps {
  logs: V1RunEvent[];
}

const SyncLogViewer: React.FC<SyncLogViewerProps> = ({ logs }) => {
  const { message } = App.useApp();
  const containerRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  // 真清空 = 本地水位线：事件流由轮询持续供给，删不掉服务端数据，此前
  // 「清空后 1 秒伪回流」等于骗用户（原因：2026-12 B5——清空只隐藏已见
  // 条目，新日志继续进入，并提供显式「继续显示全部」恢复入口）
  const [hiddenCount, setHiddenCount] = useState(0);
  const visibleLogs = logs.slice(hiddenCount);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 依赖 visibleLogs 是故意的——跟随滚动必须由新日志到达触发，effect 体不读列表内容；若无此豁免 biome check --write 会自动删掉依赖，静默回归「不再自动跟随」（2026-12 审阅 F 项；B5 起随清空语义改绑 visibleLogs）
  useEffect(() => {
    if (following && containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [visibleLogs, following]);

  const handleCopy = async () => {
    const text = visibleLogs
      .map(
        (log) =>
          `${log.created_at} [${log.level}] ${log.form_name} ${log.message}`,
      )
      .join('\n');
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      message.success('日志已复制');
    } catch {
      message.error('复制失败，请手动选择日志内容');
    }
  };

  const scrollToLatest = () => {
    setFollowing(true);
    if (containerRef.current) {
      containerRef.current.scrollTo({
        top: containerRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }
  };

  return (
    <Panel
      title="运行日志"
      extra={
        <div className="sync-log-actions">
          <span>
            {hiddenCount > 0
              ? `${visibleLogs.length} / ${logs.length} 条`
              : `${logs.length} 条`}
          </span>
          <Button.Group size="small">
            <Tooltip title="复制当前视图日志">
              <Button
                aria-label="复制当前视图日志"
                icon={<CopyOutlined />}
                disabled={visibleLogs.length === 0}
                onClick={handleCopy}
              />
            </Tooltip>
            <Tooltip title="清空当前视图（新日志会继续进入）">
              <Button
                aria-label="清空当前日志视图"
                icon={<ClearOutlined />}
                disabled={visibleLogs.length === 0}
                onClick={() => {
                  setHiddenCount(logs.length);
                  setFollowing(false);
                }}
              />
            </Tooltip>
          </Button.Group>
        </div>
      }
    >
      <div className="sync-log-shell">
        <div className="sync-log-toolbar">
          <span>
            <span
              className={`sync-log-live-dot${following ? ' is-active' : ''}`}
            />
            {following ? '自动跟随最新日志' : '已暂停自动跟随'}
          </span>
          <span>按时间正序</span>
        </div>
        <div
          ref={containerRef}
          className="sync-log-list"
          role="log"
          aria-label="同步运行日志"
          onScroll={(event) => {
            const element = event.currentTarget;
            const distanceToBottom =
              element.scrollHeight - element.scrollTop - element.clientHeight;
            setFollowing(distanceToBottom < 24);
          }}
        >
          {visibleLogs.length === 0 ? (
            <div className="sync-log-empty">
              <FileTextOutlined />
              <strong>
                {hiddenCount > 0 ? '已清空当前视图' : '暂无运行日志'}
              </strong>
              <span>
                {hiddenCount > 0
                  ? '新产生的日志会继续出现在这里'
                  : '任务启动后，执行事件将在这里按时间显示'}
              </span>
            </div>
          ) : (
            visibleLogs.map((log, index) => {
              const level = log.level.toLowerCase();
              const tone = ['error', 'warn', 'warning'].includes(level)
                ? level === 'error'
                  ? 'error'
                  : 'warning'
                : level === 'info'
                  ? 'info'
                  : 'neutral';
              // 追加 index 后缀防重复 key：同秒同表单同文案的重试事件常见，
              // 列表为追加式（时间正序），index 稳定；与 RunTimeline 同模式
              const key = `${log.created_at}-${log.form_name}-${index}`;
              return (
                <div key={key} className={`sync-log-entry is-${tone}`}>
                  <time>{log.created_at}</time>
                  <span className="sync-log-level">{log.level}</span>
                  <span className="sync-log-form">
                    {log.form_name || '系统'}
                  </span>
                  <span className="sync-log-message">{log.message}</span>
                </div>
              );
            })
          )}
        </div>
        {!following && visibleLogs.length > 0 && (
          <Button
            size="small"
            icon={<ArrowDownOutlined />}
            className="sync-log-latest"
            onClick={scrollToLatest}
          >
            回到最新
          </Button>
        )}
        {hiddenCount > 0 && (
          <div className="sync-log-toolbar">
            <Text type="secondary" style={{ fontSize: 12 }}>
              已清空 {hiddenCount.toLocaleString()} 条历史日志（仅当前视图）
            </Text>
            <Space>
              <Button
                size="small"
                type="link"
                onClick={() => {
                  setHiddenCount(0);
                  setFollowing(true);
                }}
              >
                继续显示全部
              </Button>
            </Space>
          </div>
        )}
      </div>
    </Panel>
  );
};

export default SyncLogViewer;
