#!/usr/bin/env bash
# 健康探活（docs/06-工程与基础设施/部署规范化与自动化方案.md §4.10）：
# 每 5 分钟 GET /api/health；连续 2 次失败才判定 down 并发告警（避免单次抖动误报），
# 恢复时发恢复通知。状态文件在 shared/monitor-state/。
#
# 覆盖范围：应用进程/数据库异常（服务器仍活着）。整机宕机需另配外部 uptime 监控（见方案 §4.10）。
set -Eeuo pipefail

HEALTH_URL="${LOOM_HEALTH_URL:-http://127.0.0.1:3000/api/health}"
STATE_DIR="${LOOM_MONITOR_STATE_DIR:-/opt/loom/shared/monitor-state}"
STATE_FILE="$STATE_DIR/health"
FAILS_FILE="$STATE_DIR/health-fails"
mkdir -p "$STATE_DIR"

# shellcheck source=/dev/null
source "$(dirname "$0")/alert-lib.sh"

now() { date -Is; }

body="$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null || true)"
if [ -n "$body" ] && printf '%s' "$body" | grep -q '"ok":true'; then
  prev="$(cat "$STATE_FILE" 2>/dev/null || echo up)"
  printf '0\n' > "$FAILS_FILE"
  printf 'up\n' > "$STATE_FILE"
  if [ "$prev" = "down" ]; then
    send_alert "[Loom] 服务已恢复" "时间: $(now)
URL: $HEALTH_URL
健康响应: $body" || true
  fi
  echo "[loom][monitor] health ok: $body"
  exit 0
fi

fails=$(( $(cat "$FAILS_FILE" 2>/dev/null || echo 0) + 1 ))
printf '%s\n' "$fails" > "$FAILS_FILE"
prev="$(cat "$STATE_FILE" 2>/dev/null || echo up)"

if [ "$prev" = "up" ] && [ "$fails" -ge 2 ]; then
  printf 'down\n' > "$STATE_FILE"
  send_alert "[Loom] 健康检查失败" "时间: $(now)
URL: $HEALTH_URL
连续失败: $fails 次
最近响应: ${body:-无}" || true
fi

echo "[loom][monitor][error] health check failed (连续 $fails 次，状态 $prev): ${body:-无响应}" >&2
exit 1
