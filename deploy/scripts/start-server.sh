#!/bin/bash
# Start Go server for kingdee-sync
# Usage: deploy/scripts/start-server.sh [--port 8100]
# （原因：本机 8080/8000 均已被其他项目占用（nginx 站点、容器服务），
# kingdee-sync 后端统一使用 8100，与 apps/web/config/proxy.ts 的 /api/ target 保持一致）

PORT="${1:--port}"
if [ "$PORT" = "--port" ]; then
  PORT="${2:-8100}"
else
  PORT="${1:-8100}"
fi

PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RUN_DIR="$PROJECT_ROOT/.run"
mkdir -p "$RUN_DIR"

# Stop existing Go server instances (by PID file + exe ownership check)
# （原因：2026-12-02 事故——此前按端口 grep 后 kill -9 会误杀同端口的其他项目
# （本机 8080 上另有 nginx 服务被连坐 SIGKILL）。现只杀"确认是本目录 server
# 可执行文件"的进程；其余一律不碰，端口被外部程序占用时明确报错退出）
echo "Stopping existing Go server instances..."
STOP_OK=true
if [ -f "$RUN_DIR/go-server.pid" ]; then
  OLD_PID=$(cat "$RUN_DIR/go-server.pid" 2>/dev/null)
  OLD_EXE=$(readlink -f "/proc/$OLD_PID/exe" 2>/dev/null || echo "")
  if [ -n "$OLD_PID" ] && [ "$OLD_EXE" = "$RUN_DIR/server" ]; then
    kill "$OLD_PID" 2>/dev/null || true
    sleep 2
    kill -9 "$OLD_PID" 2>/dev/null || true
  fi
  rm -f "$RUN_DIR/go-server.pid"
fi
# 兜底：按端口发现时，必须校验 /proc/<pid>/exe 属于本目录，否则拒绝 kill
for pid in $(ss -tlnp 2>/dev/null | grep ":$PORT " | grep -o 'pid=[0-9]*' | cut -d= -f2); do
  TARGET_EXE=$(readlink -f "/proc/$pid/exe" 2>/dev/null || echo "")
  if [ "$TARGET_EXE" = "$RUN_DIR/server" ]; then
    kill "$pid" 2>/dev/null || true
    sleep 1
    kill -9 "$pid" 2>/dev/null || true
  else
    echo "ERROR: port $PORT is held by a foreign process (pid=$pid exe=${TARGET_EXE:-<unreadable>}); refusing to kill it." >&2
    echo "       Another application is using this port. Resolve the port conflict before deploying." >&2
    STOP_OK=false
  fi
done
[ "$STOP_OK" = true ] || exit 1
sleep 1

# Always rebuild to ensure latest code
cd "$PROJECT_ROOT/apps/server"
echo "Building Go server..."
go build -o "$RUN_DIR/server" ./cmd/server/ || exit 1

# Start server
echo "Starting Go server on port $PORT..."
cd "$PROJECT_ROOT"
SYNC_CONFIG_DIR="$PROJECT_ROOT/packages/sync-config" LISTEN_PORT=$PORT nohup "$RUN_DIR/server" > "$RUN_DIR/go-server.log" 2>&1 &
echo $! > "$RUN_DIR/go-server.pid"

sleep 3

# Check if started successfully
if kill -0 $(cat "$RUN_DIR/go-server.pid") 2>/dev/null; then
  echo "Go server started successfully (PID: $(cat "$RUN_DIR/go-server.pid"))"
  curl -s --max-time 3 http://127.0.0.1:$PORT/health
else
  echo "Failed to start Go server. Check $RUN_DIR/go-server.log"
  exit 1
fi
