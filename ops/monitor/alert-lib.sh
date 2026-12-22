#!/usr/bin/env bash
# 监控告警公共函数（被 health-check.sh / check-disk.sh source）。
#
# 邮件发送复用应用侧唯一发信出口 `src/lib/mail.ts`（scripts/send-alert.ts），
# 与魔法链接同一套 SMTP/Resend 配置与 From 规则，不在运维脚本里另写 SMTP 客户端。
# 收件人：LOOM_ALERT_TO（可在 /opt/loom/shared/monitor.env 配置）；留空回退 SMTP_USER。
# 未配置收件人或发信通道时只打日志、返回 0，不阻断探活本身。

# send_alert <主题> <正文>
send_alert() {
  local subject="$1" body="${2:-}"
  local app_dir="${LOOM_APP_DIR:-/opt/loom/current}"
  local tsx="$app_dir/node_modules/.bin/tsx"

  if [ ! -f "$app_dir/scripts/send-alert.ts" ] || [ ! -x "$tsx" ]; then
    echo "[loom][alert] 当前 release 缺少 scripts/send-alert.ts 或 tsx，跳过邮件：$subject" >&2
    return 0
  fi

  local out rc=0
  out="$(
    cd "$app_dir" && \
      LOOM_ENV_FILE="${LOOM_ENV_FILE:-/opt/loom/shared/.env}" \
      LOOM_ALERT_TO="${LOOM_ALERT_TO:-}" \
      "$tsx" scripts/send-alert.ts "$subject" "$body" 2>&1
  )" || rc=$?
  if [ -n "$out" ]; then printf '%s\n' "$out" >&2; fi
  return "$rc"
}
