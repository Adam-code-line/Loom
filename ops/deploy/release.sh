#!/usr/bin/env bash
# Loom 发布 / 回滚脚本（docs/06-工程与基础设施/部署规范化与自动化方案.md §4.4）。
#
# 服务器安装位置：/opt/loom/shared/bin/loom-deploy（由 ops/bootstrap.sh 或发布同步安装）
#
# 用法：
#   loom-deploy release <sha> --tar <tar路径> [--source ci|manual]
#   loom-deploy rollback [release-id]     # 不指定时回滚到上一次发布前的版本
#   loom-deploy status
#
# 目录布局：
#   /opt/loom/shared/.env                    唯一权威环境变量（chmod 600）
#   /opt/loom/shared/bin/                    脚本
#   /opt/loom/shared/backups/                迁移前快照 + 每日备份
#   /opt/loom/shared/logs/                   每次发布的 install/build/migrate 日志
#   /opt/loom/shared/deploy-log.ndjson       发布记录（追加）
#   /opt/loom/shared/previous-release        上一次发布前的 release id（供回滚）
#   /opt/loom/releases/<ts>-<sha>/           一次发布的完整目录
#   /opt/loom/current -> releases/...        原子切换软链
#
# 任何失败都不改变线上：构建/安装/迁移失败删半成品；切换后失败自动切回上一版。
set -Eeuo pipefail
umask 027

ROOT="${LOOM_ROOT:-/opt/loom}"
SHARED="$ROOT/shared"
RELEASES="$ROOT/releases"
CURRENT="$ROOT/current"
BIN="$SHARED/bin"
ENV_FILE="$SHARED/.env"
DEPLOY_LOG="$SHARED/deploy-log.ndjson"
PREVIOUS_FILE="$SHARED/previous-release"
BACKUPS="$SHARED/backups"
LOGS="$SHARED/logs"
LOCK_FILE="$SHARED/deploy.lock"
KEEP="${LOOM_KEEP_RELEASES:-3}"
MIN_FREE_KB="${LOOM_MIN_FREE_KB:-3000000}"
DB_CONTAINER="${LOOM_DB_CONTAINER:-loom-db}"
DB_NAME="${LOOM_DB_NAME:-loom}"
DB_USER="${LOOM_DB_USER:-postgres}"
HEALTH_URL="${LOOM_HEALTH_URL:-http://127.0.0.1:3000/api/health}"
BASE_URL="${LOOM_BASE_URL:-http://127.0.0.1:3000}"
HEALTH_TIMEOUT="${LOOM_HEALTH_TIMEOUT:-90}"

# 发布流程状态（die 的失败分支依赖这些全局量）
SHA=""
SOURCE="manual"
REL_ID="-"
REL_DIR=""
SWITCHED=0
OLD_CURRENT=""
OLD_SHA=""
START_SECONDS=$SECONDS

log() { echo "[loom-deploy] $*"; }
warn() { echo "[loom-deploy][warn] $*" >&2; }

usage() {
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
}

record() {
  local sha="$1" release="$2" result="$3" source="$4" duration="$5"
  mkdir -p "$SHARED"
  printf '{"ts":"%s","sha":"%s","release":"%s","result":"%s","source":"%s","operator":"%s","durationSec":%s}\n' \
    "$(date -Is)" "$sha" "$release" "$result" "$source" "$(whoami)" "$duration" >> "$DEPLOY_LOG" || true
}

acquire_lock() {
  mkdir -p "$SHARED" "$RELEASES" "$LOGS" "$BACKUPS" "$BIN"
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    echo "[loom-deploy][error] 另一个发布/回滚正在进行（锁文件 $LOCK_FILE），终止" >&2
    exit 1
  fi
}

# root（手工 SSH）直接 systemctl；受限部署用户（CD）走 sudoers 白名单里的 restart 命令
restart_services() {
  if [ "$(id -u)" -eq 0 ]; then
    systemctl restart loom-web loom-worker
  else
    sudo -n systemctl restart loom-web loom-worker
  fi
}

http_code() {
  curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$1" 2>/dev/null || true
}

# 等待 /api/health 200 且 ok=true、db=up（可选校验 sha）。
# allow_legacy=1 时，目标为 P0 之前无 /api/health 的旧版退回首页/登录页 200 判定（仅回滚过渡用）。
wait_health() {
  local expect_sha="$1" allow_legacy="${2:-0}"
  local deadline=$((SECONDS + HEALTH_TIMEOUT))
  local body code
  while [ "$SECONDS" -lt "$deadline" ]; do
    body="$(curl -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null || true)"
    if [ -n "$body" ] && printf '%s' "$body" | grep -q '"ok":true' && printf '%s' "$body" | grep -q '"db":"up"'; then
      if [ -z "$expect_sha" ] || printf '%s' "$body" | grep -q "\"sha\":\"$expect_sha\""; then
        return 0
      fi
    fi
    code="$(http_code "$HEALTH_URL")"
    if [ "$allow_legacy" = "1" ] && [ "$code" = "404" ]; then
      if [ "$(http_code "$BASE_URL/")" = "200" ] && [ "$(http_code "$BASE_URL/login")" = "200" ]; then
        warn "目标 release 无 /api/health（旧版），按首页/登录页 200 判定存活"
        return 0
      fi
    fi
    sleep 2
  done
  return 1
}

sha_of_release() {
  local dir="$1" f="$1/.loom-build.json" sha=""
  if [ -f "$f" ]; then
    sha="$(sed -n 's/.*"sha"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$f" | head -1)"
  fi
  printf '%s' "${sha:-}"
}

install_atomic() {
  local src="$1" dst="$2" tmp
  tmp="$(dirname "$dst")/.$(basename "$dst").tmp.$$"
  cp "$src" "$tmp"
  chmod 755 "$tmp"
  mv -f "$tmp" "$dst"
}

sync_ops() {
  local rel="$1" pair src dst
  for pair in \
    "ops/deploy/release.sh:loom-deploy" \
    "ops/deploy/smoke.sh:smoke.sh" \
    "ops/backup/backup.sh:backup.sh" \
    "ops/backup/verify-restore.sh:verify-restore.sh" \
    "ops/monitor/alert-lib.sh:alert-lib.sh" \
    "ops/monitor/health-check.sh:health-check.sh" \
    "ops/monitor/check-disk.sh:check-disk.sh"; do
    src="${pair%%:*}"
    dst="${pair##*:}"
    if [ -f "$rel/$src" ]; then
      install_atomic "$rel/$src" "$BIN/$dst"
    fi
  done
}

# release 流程失败处理：切换前删半成品不动线上；切换后自动切回上一版并记录
die() {
  local msg="$1"
  echo "[loom-deploy][error] $msg" >&2
  local duration=$((SECONDS - START_SECONDS))
  if [ "$SWITCHED" = "1" ]; then
    echo "[loom-deploy][error] 切换后失败，开始自动回滚…" >&2
    local result="failed"
    if [ -n "$OLD_CURRENT" ] && [ -d "$OLD_CURRENT" ]; then
      ln -sfn "$OLD_CURRENT" "$CURRENT" || true
      restart_services || true
      if wait_health "$OLD_SHA" 1; then
        result="rolled_back"
        echo "[loom-deploy] 已自动回滚到 $(basename "$OLD_CURRENT")" >&2
      else
        echo "[loom-deploy][error] 自动回滚后健康检查仍未通过，请人工介入（systemctl status loom-web loom-worker）" >&2
      fi
    fi
    record "$SHA" "$REL_ID" "$result" "$SOURCE" "$duration"
    echo "[loom-deploy][error] 本次发布日志：$LOGS/build-$REL_ID.log / $LOGS/migrate-$REL_ID.log" >&2
    exit 1
  fi

  if [ -n "$REL_DIR" ] && [ -d "$REL_DIR" ]; then
    rm -rf "$REL_DIR" || true
  fi
  record "$SHA" "$REL_ID" "failed" "$SOURCE" "$duration"
  echo "[loom-deploy][error] 发布失败，线上未变更" >&2
  exit 1
}

prune_releases() {
  local current_id prev_id d id kept=0
  current_id="$(basename "$(readlink -f "$CURRENT" 2>/dev/null || echo none)")"
  prev_id="$(cat "$PREVIOUS_FILE" 2>/dev/null || true)"
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    id="$(basename "$d")"
    if [ "$id" = "$current_id" ] || [ "$id" = "$prev_id" ] || [ "$kept" -lt "$KEEP" ]; then
      kept=$((kept + 1))
    else
      rm -rf "$d" || true
      log "清理旧 release：$id"
    fi
  done < <(ls -1dt "$RELEASES"/*/ 2>/dev/null || true)
}

cmd_release() {
  local tar="" source="manual" sha=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --tar)
        tar="${2:-}"
        shift 2
        ;;
      --source)
        source="${2:-}"
        shift 2
        ;;
      -*)
        die "未知参数：$1"
        ;;
      *)
        if [ -z "$sha" ]; then sha="$1"; else die "多余的位置参数：$1"; fi
        shift
        ;;
    esac
  done

  SHA="$sha"
  SOURCE="$source"
  START_SECONDS=$SECONDS

  case "$SHA" in
    "" ) die "缺少目标 sha（用法：loom-deploy release <sha> --tar <tar路径>）" ;;
  esac
  if ! printf '%s' "$SHA" | grep -Eq '^[0-9a-fA-F]{7,40}$'; then
    die "sha 格式非法：$SHA"
  fi
  case "$SOURCE" in
    ci|manual) ;;
    *) die "--source 只支持 ci 或 manual" ;;
  esac

  acquire_lock

  # ── 0. 预检 ────────────────────────────────────────────────────────
  [ -n "$tar" ] && [ -f "$tar" ] || die "必须通过 --tar 提供源码 tar（当前：${tar:-未提供}）"
  [ -f "$ENV_FILE" ] || die "缺少环境变量文件 $ENV_FILE"
  local env_perm
  env_perm="$(stat -c '%a' "$ENV_FILE")"
  if [ "$env_perm" != "600" ]; then
    warn "$ENV_FILE 权限为 $env_perm（建议 600）"
  fi

  local free_kb
  free_kb="$(df -Pk "$ROOT" | awk 'NR==2 {print $4}')"
  if [ "$free_kb" -lt "$MIN_FREE_KB" ]; then
    die "磁盘余量不足：可用 $((free_kb / 1024))MB，要求至少 $((MIN_FREE_KB / 1024))MB"
  fi

  REL_ID="$(date +%Y%m%d-%H%M%S)-$(printf '%s' "$SHA" | cut -c1-7)"
  REL_DIR="$RELEASES/$REL_ID"
  if [ -e "$REL_DIR" ]; then
    die "目标 release 目录已存在：$REL_DIR"
  fi

  OLD_CURRENT="$(readlink -f "$CURRENT" 2>/dev/null || true)"
  OLD_SHA=""
  if [ -n "$OLD_CURRENT" ] && [ -d "$OLD_CURRENT" ]; then
    OLD_SHA="$(sha_of_release "$OLD_CURRENT")"
  fi
  log "开始发布：sha=$SHA release=$REL_ID source=$SOURCE 当前=$(basename "${OLD_CURRENT:-none}")"

  # ── 1. 落码 ────────────────────────────────────────────────────────
  mkdir -p "$REL_DIR"
  if ! tar -xf "$tar" -C "$REL_DIR" --no-same-owner; then
    die "解包源码 tar 失败：$tar"
  fi
  if [ ! -f "$REL_DIR/package.json" ]; then
    die "tar 内容不合法：缺少 package.json"
  fi
  printf '{"sha":"%s","builtAt":"%s"}\n' "$SHA" "$(date -Is)" > "$REL_DIR/.loom-build.json"
  log "代码已落地：$REL_DIR"

  # ── 2. 安装依赖 ────────────────────────────────────────────────────
  log "pnpm install --frozen-lockfile（日志：$LOGS/install-$REL_ID.log）"
  if ! (cd "$REL_DIR" && pnpm install --frozen-lockfile 2>&1 | tee "$LOGS/install-$REL_ID.log"); then
    die "依赖安装失败"
  fi

  # ── 3. 环境变量校验（复用 assertEnv，格式/必需项不过直接终止）────────
  log "校验环境变量：$ENV_FILE"
  if ! (cd "$REL_DIR" && pnpm exec tsx scripts/check-env.ts "$ENV_FILE"); then
    die "环境变量校验未通过"
  fi

  # ── 4. 受限构建（2G 机器内存配方；日志落文件）─────────────────────
  log "pnpm build（受限配方，日志：$LOGS/build-$REL_ID.log）"
  local build_start=$SECONDS
  if command -v taskset >/dev/null 2>&1; then
    if ! (cd "$REL_DIR" && taskset -c 0 env NODE_OPTIONS=--max-old-space-size=1536 pnpm build 2>&1 | tee "$LOGS/build-$REL_ID.log"); then
      die "构建失败"
    fi
  else
    if ! (cd "$REL_DIR" && env NODE_OPTIONS=--max-old-space-size=1536 pnpm build 2>&1 | tee "$LOGS/build-$REL_ID.log"); then
      die "构建失败"
    fi
  fi
  log "构建完成，用时 $((SECONDS - build_start))s"

  # ── 5. 迁移前快照（如果有尚未应用的迁移）───────────────────────────
  local db_url="${DATABASE_URL:-}"
  if [ -z "$db_url" ]; then
    db_url="$(grep -m1 '^DATABASE_URL=' "$ENV_FILE" | cut -d= -f2- || true)"
  fi
  [ -n "$db_url" ] || die "环境变量缺少 DATABASE_URL"
  export DATABASE_URL="$db_url"

  local applied dir d pending=0
  applied="$(docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc \
    'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL' 2>/dev/null | tr -d '\r' || true)"
  for d in $(ls -1 "$REL_DIR/prisma/migrations" | grep -v '^migration_lock.toml$'); do
    if ! printf '%s\n' "$applied" | grep -qx "$d"; then
      pending=1
      break
    fi
  done

  if [ "$pending" = "1" ]; then
    local dump="$BACKUPS/pre-migrate-$REL_ID.dump"
    log "检测到未应用迁移，先做迁移前快照：$dump"
    if ! docker exec "$DB_CONTAINER" pg_dump -U "$DB_USER" -Fc "$DB_NAME" > "$dump.tmp"; then
      rm -f "$dump.tmp"
      die "迁移前快照失败"
    fi
    if [ ! -s "$dump.tmp" ]; then
      rm -f "$dump.tmp"
      die "迁移前快照产物为空"
    fi
    mv "$dump.tmp" "$dump"
  else
    log "无待应用迁移"
  fi

  # ── 6. 应用迁移（非交互）─────────────────────────────────────────
  log "prisma migrate deploy（日志：$LOGS/migrate-$REL_ID.log）"
  if ! (cd "$REL_DIR" && pnpm exec prisma migrate deploy 2>&1 | tee "$LOGS/migrate-$REL_ID.log"); then
    die "prisma migrate deploy 失败"
  fi

  # ── 7. 原子切换 ────────────────────────────────────────────────────
  if ! ln -sfn "$REL_DIR" "$CURRENT"; then
    die "切换 current 软链失败"
  fi
  SWITCHED=1
  log "current -> $REL_ID"

  # ── 8. 重启双进程 ──────────────────────────────────────────────────
  if ! restart_services; then
    die "重启 loom-web / loom-worker 失败"
  fi
  if ! systemctl is-active --quiet loom-web; then
    die "loom-web 未进入 active"
  fi
  if ! systemctl is-active --quiet loom-worker; then
    die "loom-worker 未进入 active"
  fi

  # ── 9. 健康检查 ────────────────────────────────────────────────────
  log "等待健康检查 $HEALTH_URL（期望 sha=$SHA）"
  if ! wait_health "$SHA" 0; then
    die "健康检查失败（期望 ok=true、db=up、sha=$SHA）"
  fi

  # ── 10. 冒烟 ───────────────────────────────────────────────────────
  if [ -f "$BIN/smoke.sh" ]; then
    log "执行冒烟检查"
    if ! bash "$BIN/smoke.sh" "$BASE_URL" "$SHA"; then
      die "冒烟检查失败"
    fi
  else
    warn "未找到 $BIN/smoke.sh，跳过冒烟检查"
  fi

  # ── 11. 收尾：同步 ops 脚本、记录、清理旧 release ───────────────────
  sync_ops "$REL_DIR"
  if [ -n "$OLD_CURRENT" ] && [ -d "$OLD_CURRENT" ]; then
    basename "$OLD_CURRENT" > "$PREVIOUS_FILE"
  fi
  prune_releases
  record "$SHA" "$REL_ID" "success" "$SOURCE" "$((SECONDS - START_SECONDS))"
  log "发布成功：$REL_ID（用时 $((SECONDS - START_SECONDS))s，上次版本：$(cat "$PREVIOUS_FILE" 2>/dev/null || echo 无)）"
}

cmd_rollback() {
  local target_arg="${1:-}"
  START_SECONDS=$SECONDS
  acquire_lock

  local current_dir old_id target_id target target_sha
  current_dir="$(readlink -f "$CURRENT" 2>/dev/null || true)"
  old_id="$(basename "${current_dir:-}")"
  [ -n "$current_dir" ] && [ -d "$current_dir" ] || die "当前没有可切换的 release（current 未设置）"
  OLD_SHA="$(sha_of_release "$current_dir")"

  if [ -n "$target_arg" ]; then
    target_id="$target_arg"
  else
    target_id="$(cat "$PREVIOUS_FILE" 2>/dev/null || true)"
    [ -n "$target_id" ] || die "没有可回滚的上一版本记录（$PREVIOUS_FILE 为空）"
  fi
  if ! printf '%s' "$target_id" | grep -Eq '^[A-Za-z0-9._-]+$'; then
    die "release id 非法：$target_id"
  fi
  target="$RELEASES/$target_id"
  [ -d "$target" ] || die "目标 release 不存在：$target"
  [ "$target" != "$current_dir" ] || log "目标与当前版本相同：$target_id"

  target_sha="$(sha_of_release "$target")"
  log "回滚：$(basename "$current_dir") -> $target_id（sha=${target_sha:-unknown}）"

  revert_to_old() {
    ln -sfn "$current_dir" "$CURRENT" || true
    restart_services || true
    if wait_health "$OLD_SHA" 1; then
      echo "[loom-deploy] 已恢复原版本 $(basename "$current_dir")" >&2
    else
      echo "[loom-deploy][error] 恢复原版本后健康检查未通过，请人工介入" >&2
    fi
  }

  ln -sfn "$target" "$CURRENT"
  if ! restart_services; then
    revert_to_old
    die "重启服务失败，回滚中止"
  fi
  if ! wait_health "$target_sha" 1; then
    revert_to_old
    die "目标版本健康检查失败，回滚中止"
  fi
  if [ -f "$BIN/smoke.sh" ]; then
    if ! LOOM_SMOKE_ALLOW_LEGACY=1 bash "$BIN/smoke.sh" "$BASE_URL" "$target_sha"; then
      revert_to_old
      die "目标版本冒烟失败，回滚中止"
    fi
  fi

  # 记录"上一个版本"为刚离开的版本，便于再次 rollback 切回（显式指定 release-id 可跳出）
  printf '%s\n' "$old_id" > "$PREVIOUS_FILE"
  record "$target_sha" "$target_id" "rollback" "${LOOM_DEPLOY_SOURCE:-manual}" "$((SECONDS - START_SECONDS))"
  log "回滚成功：current -> $target_id"
}

cmd_status() {
  echo "current: $(readlink -f "$CURRENT" 2>/dev/null || echo '(未设置)')"
  echo "releases:"
  ls -1dt "$RELEASES"/*/ 2>/dev/null | while IFS= read -r d; do echo "  $(basename "$d")"; done || true
  echo "services: $(systemctl is-active loom-web 2>/dev/null || true) / worker: $(systemctl is-active loom-worker 2>/dev/null || true)"
  echo "backup timer: $(systemctl is-active loom-backup.timer 2>/dev/null || true)"
  echo "health: $(curl -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null || echo '(不可达)')"
  echo "last deploy logs:"
  tail -n 3 "$DEPLOY_LOG" 2>/dev/null || echo "  (无)"
}

CMD="${1:-}"
shift || true
case "$CMD" in
  release) cmd_release "$@" ;;
  rollback) cmd_rollback "$@" ;;
  status) cmd_status ;;
  help|-h|--help) usage ;;
  *)
    usage >&2
    exit 2
    ;;
esac
