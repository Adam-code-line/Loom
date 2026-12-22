#!/usr/bin/env bash
# Loom 发布后冒烟检查（docs/06-工程与基础设施/部署规范化与自动化方案.md §4.7）。
#
# 用法：
#   smoke.sh [baseUrl] [期望sha]
# 可选环境变量：
#   LOOM_PUBLIC_URL=http://公网地址   额外检查公网入口与反代重定向
#   LOOM_SMOKE_ALLOW_LEGACY=1         允许无 /api/health 的旧版（仅 rollback 过渡用）
#
# 任一检查失败即非零退出，部署脚本据此触发自动回滚。
set -Eeuo pipefail

BASE="${1:-${LOOM_BASE_URL:-http://127.0.0.1:3000}}"
EXPECT_SHA="${2:-}"
ALLOW_LEGACY="${LOOM_SMOKE_ALLOW_LEGACY:-0}"

ok() { echo "[loom-smoke] $*"; }
warn() { echo "[loom-smoke][warn] $*" >&2; }
fail() { echo "[loom-smoke][error] $*" >&2; exit 1; }

get_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$1" 2>/dev/null || true; }
post_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 -X POST -H 'Content-Type: application/json' -d '{}' "$1" 2>/dev/null || true; }

# ── 1. 健康检查 ──────────────────────────────────────────────────────
health_code="$(get_code "$BASE/api/health")"
if [ "$health_code" = "404" ] && [ "$ALLOW_LEGACY" = "1" ]; then
  warn "目标无 /api/health（旧版），退回首页/登录页检查"
else
  [ "$health_code" = "200" ] || fail "GET /api/health 期望 200，实际 $health_code"
  body="$(curl -fsS --max-time 5 "$BASE/api/health" 2>/dev/null || true)"
  [ -n "$body" ] || fail "GET /api/health 响应为空"
  printf '%s' "$body" | grep -q '"ok":true' || fail "health 未返回 ok=true：$body"
  printf '%s' "$body" | grep -q '"db":"up"' || fail "health 未返回 db=up：$body"
  if [ -n "$EXPECT_SHA" ]; then
    printf '%s' "$body" | grep -q "\"sha\":\"$EXPECT_SHA\"" || fail "health.sha 与期望不一致：期望 $EXPECT_SHA，实际 $body"
  fi
  ok "健康检查通过（$body）"
fi

# ── 2. 基础页面 ──────────────────────────────────────────────────────
[ "$(get_code "$BASE/")" = "200" ] || fail "GET / 非 200"
[ "$(get_code "$BASE/login")" = "200" ] || fail "GET /login 非 200"
ok "首页与登录页 200"

# ── 3. 未鉴权投递端点必须 401 ────────────────────────────────────────
for path in /api/external/inbox /api/wiki/clip; do
  code="$(post_code "$BASE$path")"
  [ "$code" = "401" ] || fail "未鉴权 POST $path 期望 401，实际 $code"
done
ok "未鉴权投递端点返回 401"

# ── 4. 公网入口检查（可选）───────────────────────────────────────────
if [ -n "${LOOM_PUBLIC_URL:-}" ]; then
  pub="${LOOM_PUBLIC_URL%/}"
  pub_health="$(get_code "$pub/api/health")"
  if [ "$pub_health" = "404" ] && [ "$ALLOW_LEGACY" = "1" ]; then
    warn "公网目标无 /api/health（旧版），跳过公网健康检查"
  else
    [ "$pub_health" = "200" ] || fail "公网 /api/health 非 200"
  fi
  [ "$(get_code "$pub/")" = "200" ] || fail "公网 / 非 200"
  [ "$(get_code "$pub/login")" = "200" ] || fail "公网 /login 非 200"
  redir="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 8 "$pub/c/new" 2>/dev/null || true)"
  redir_code="${redir%% *}"
  redir_loc="${redir#* }"
  case "$redir_code" in
    301|302|303|307|308) ;;
    *) fail "公网 /c/new 期望重定向到登录页，实际 $redir_code" ;;
  esac
  case "$redir_loc" in
    "$pub/login"*) ;;
    *) fail "公网 /c/new 重定向目标异常（疑似反代 origin 回归）：$redir_loc" ;;
  esac
  ok "公网入口与反代重定向通过"
else
  ok "未配置 LOOM_PUBLIC_URL，跳过公网入口检查"
fi

ok "全部冒烟检查通过"
