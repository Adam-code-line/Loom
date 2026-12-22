#!/usr/bin/env bash
# 磁盘水位检查（docs/06-工程与基础设施/部署规范化与自动化方案.md §4.10）：
# 每小时检查根分区使用率，超过阈值（默认 85%）进入 warn 状态并发告警；恢复后发恢复通知。
# 状态文件在 shared/monitor-state/，依赖 alert-lib.sh 的 SMTP 发信。
set -Eeuo pipefail

THRESHOLD="${LOOM_DISK_WARN_PERCENT:-85}"
STATE_DIR="${LOOM_MONITOR_STATE_DIR:-/opt/loom/shared/monitor-state}"
STATE_FILE="$STATE_DIR/disk"
mkdir -p "$STATE_DIR"

# shellcheck source=/dev/null
source "$(dirname "$0")/alert-lib.sh"

now() { date -Is; }
usage="$(df -Pk / | awk 'NR==2 {gsub("%", "", $5); print $5}')"
free_mb="$(df -Pk / | awk 'NR==2 {printf "%.0f", $4 / 1024}')"
prev="$(cat "$STATE_FILE" 2>/dev/null || echo ok)"

if [ "$usage" -lt "$THRESHOLD" ]; then
  printf 'ok\n' > "$STATE_FILE"
  if [ "$prev" = "warn" ]; then
    send_alert "[Loom] 磁盘水位已恢复" "时间: $(now)
根分区使用率: ${usage}%（阈值 ${THRESHOLD}%），可用 ${free_mb}MB" || true
  fi
  echo "[loom][monitor] disk ok: ${usage}% (free ${free_mb}MB)"
  exit 0
fi

printf 'warn\n' > "$STATE_FILE"
if [ "$prev" != "warn" ]; then
  send_alert "[Loom] 磁盘水位告警" "时间: $(now)
根分区使用率: ${usage}%（阈值 ${THRESHOLD}%），可用 ${free_mb}MB
建议检查：/opt/loom/releases 清理、shared/backups、/var/log/journal、Docker 数据" || true
fi
echo "[loom][monitor][error] disk usage ${usage}% >= ${THRESHOLD}% (free ${free_mb}MB)" >&2
exit 1
