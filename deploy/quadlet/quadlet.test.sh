#!/usr/bin/env bash
# Quadlet 单元守护测试：
# 1) 端口策略——API 端口 8000 的 PublishPort 必须绑定回环（管理台无内置认证，
#    API 不得直接对外发布；对外入口只允许 web:8001）。
#    （原因：2026-11-26 架构审阅 F1，原单元 8000 监听 0.0.0.0 绕过 nginx）
# 2) 漂移守护——在装有生产单元的本机上，去注释后与仓库版本逐字比对，
#    宿主机与权威源不一致即失败。
#    （原因：单元历史上只活在 /etc/containers/systemd，仓库与现实脱节）
# 3) 发布链守护——build-and-run.sh 的 restart 与单元存在性校验必须覆盖 Pod 单元。
#    （原因：2026-11-13 只 restart api/web 导致 Pod 被回收、Dependency failed 停摆）
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$HERE/../.." && pwd)"
fail=0
note() { printf '%s\n' "$*"; }
check() { # $1=描述 $2=0/1 通过与否
  if [ "$2" -eq 0 ]; then note "PASS: $1"; else note "FAIL: $1"; fail=1; fi
}

POD="$HERE/kingdee-sync.pod"

# ---- 1. 端口策略 ----
bad="$(grep -E '^PublishPort=' "$POD" | grep -E ':8000(:|$)' | grep -v '^PublishPort=127\.0\.0\.1:' || true)"
check "kingdee-sync.pod: 8000 端口的 PublishPort 均绑定 127.0.0.1" $([ -z "$bad" ] && echo 0 || echo 1)
web_ok="$(grep -E '^PublishPort=8001:80$' "$POD" || true)"
check "kingdee-sync.pod: web 对外入口 8001:80 存在" $([ -n "$web_ok" ] && echo 0 || echo 1)

# ---- 2. 漂移守护（本机存在生产单元时）----
strip_comments() { grep -vE '^[[:space:]]*#' "$1" | sed -E 's/[[:space:]]+$//'; }
if [ -d /etc/containers/systemd ]; then
  for f in kingdee-sync.pod kingdee-sync-api.container kingdee-sync-web.container; do
    live="/etc/containers/systemd/$f"
    if [ -f "$live" ]; then
      if diff <(strip_comments "$live") <(strip_comments "$HERE/$f") >/dev/null; then
        check "生产单元与仓库权威源一致: $f" 0
      else
        note "FAIL: 生产单元与仓库权威源漂移: $f"
        diff <(strip_comments "$live") <(strip_comments "$HERE/$f") || true
        fail=1
      fi
    else
      note "SKIP: 本机无 $live（全新机器属正常）"
    fi
  done
else
  note "SKIP: 无 /etc/containers/systemd（CI 环境属正常）"
fi

# ---- 3. 发布链守护 ----
script="$REPO_ROOT/deploy/scripts/build-and-run.sh"
grep -q 'systemctl restart "$POD_UNIT" "$API_UNIT" "$WEB_UNIT"' "$script"
check "build-and-run.sh: restart 链覆盖 Pod 单元" 0
grep -q 'systemctl cat "$POD_UNIT"' "$script"
check "build-and-run.sh: 单元存在性校验覆盖 Pod 单元" 0

exit $fail
