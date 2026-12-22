#!/usr/bin/env bash
# Loom 每日备份（docs/06-工程与基础设施/部署规范化与自动化方案.md §4.6）
#
# 备份对象：
#   1. PostgreSQL（docker 容器 loom-db）→ pg_dump -Fc
#   2. 站内上传附件目录 → tar.gz
# 保留策略：本地各保留最近 7 份；配置 LOOM_OSS_BUCKET 后同步一份到阿里云 OSS。
#
# 可配置环境变量（也可放 /opt/loom/shared/backup.env）：
#   LOOM_BACKUP_ROOT   本地备份根目录（默认 /opt/loom/shared/backups）
#   LOOM_UPLOADS_DIR   附件目录（默认 /opt/loom/shared/data/uploads，回退 /opt/loom/data/uploads）
#   LOOM_DB_CONTAINER  PostgreSQL 容器名（默认 loom-db）
#   LOOM_DB_NAME       数据库名（默认 loom）
#   LOOM_DB_USER       数据库用户（默认 postgres）
#   LOOM_LOCAL_KEEP    本地产物保留份数（默认 7）
#   LOOM_OSS_BUCKET    OSS 桶名（留空 = 仅本地保留）
#   LOOM_OSS_PREFIX    OSS 前缀目录（默认 loom-backups）
#
# 失败一律以非零退出，systemd 会把 unit 标 failed，配合 journalctl -u loom-backup 查看。
set -euo pipefail
umask 077

BACKUP_ROOT="${LOOM_BACKUP_ROOT:-/opt/loom/shared/backups}"
DB_CONTAINER="${LOOM_DB_CONTAINER:-loom-db}"
DB_NAME="${LOOM_DB_NAME:-loom}"
DB_USER="${LOOM_DB_USER:-postgres}"
LOCAL_KEEP="${LOOM_LOCAL_KEEP:-7}"
OSS_BUCKET="${LOOM_OSS_BUCKET:-}"
OSS_PREFIX="${LOOM_OSS_PREFIX:-loom-backups}"

# 兼容 P0 阶段附件仍在旧布局 /opt/loom/data/uploads 的情况
UPLOADS_DIR="${LOOM_UPLOADS_DIR:-}"
if [ -z "$UPLOADS_DIR" ]; then
  for candidate in /opt/loom/shared/data/uploads /opt/loom/data/uploads; do
    if [ -d "$candidate" ]; then
      UPLOADS_DIR="$candidate"
      break
    fi
  done
fi

log() { echo "[loom][backup] $*"; }
fail() { echo "[loom][backup][error] $*" >&2; exit 1; }

TS="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_ROOT"

# ── 0. 前置检查 ──────────────────────────────────────────────────────
command -v docker >/dev/null 2>&1 || fail "未找到 docker"
docker inspect -f '{{.State.Running}}' "$DB_CONTAINER" 2>/dev/null | grep -qx true \
  || fail "数据库容器 $DB_CONTAINER 未运行"

# ── 1. 数据库 dump ───────────────────────────────────────────────────
DB_FILE="$BACKUP_ROOT/loom-db-$TS.dump"
DB_TMP="$DB_FILE.tmp"
log "开始导出数据库 $DB_NAME → $DB_FILE"
docker exec "$DB_CONTAINER" pg_dump -U "$DB_USER" -Fc "$DB_NAME" > "$DB_TMP"
[ -s "$DB_TMP" ] || fail "pg_dump 产物为空"
# 可读性自检：能列出归档目录才算有效备份
docker exec -i "$DB_CONTAINER" pg_restore --list < "$DB_TMP" >/dev/null \
  || { rm -f "$DB_TMP"; fail "pg_restore --list 校验失败，产物不可用"; }
mv "$DB_TMP" "$DB_FILE"
log "数据库备份完成：$(du -h "$DB_FILE" | awk '{print $1}')"

# ── 2. 附件归档 ──────────────────────────────────────────────────────
UPLOADS_FILE=""
if [ -n "$UPLOADS_DIR" ] && [ -d "$UPLOADS_DIR" ]; then
  UPLOADS_FILE="$BACKUP_ROOT/loom-uploads-$TS.tar.gz"
  log "归档附件目录 $UPLOADS_DIR → $UPLOADS_FILE"
  tar -czf "$UPLOADS_FILE.tmp" -C "$(dirname "$UPLOADS_DIR")" "$(basename "$UPLOADS_DIR")"
  [ -s "$UPLOADS_FILE.tmp" ] || fail "附件归档产物为空"
  mv "$UPLOADS_FILE.tmp" "$UPLOADS_FILE"
  log "附件归档完成：$(du -h "$UPLOADS_FILE" | awk '{print $1}')"
else
  log "未找到附件目录，跳过附件归档（首次部署尚无上传时正常）"
fi

# ── 3. 本地保留最近 N 份 ─────────────────────────────────────────────
prune_local() {
  local pattern="$1"
  local files
  files="$(ls -1t $BACKUP_ROOT/$pattern 2>/dev/null || true)"
  local count
  count="$(printf '%s\n' "$files" | grep -c . || true)"
  if [ "$count" -gt "$LOCAL_KEEP" ]; then
    printf '%s\n' "$files" | tail -n +"$((LOCAL_KEEP + 1))" | while read -r old; do
      [ -n "$old" ] && rm -f "$old" && log "清理过期本地备份：$(basename "$old")"
    done
  fi
}
prune_local 'loom-db-*.dump'
prune_local 'loom-uploads-*.tar.gz'

# ── 4. 异地同步（可选）───────────────────────────────────────────────
if [ -n "$OSS_BUCKET" ]; then
  command -v ossutil >/dev/null 2>&1 || fail "已配置 LOOM_OSS_BUCKET 但未找到 ossutil"
  log "同步到 OSS：oss://$OSS_BUCKET/$OSS_PREFIX/"
  ossutil cp -f "$DB_FILE" "oss://$OSS_BUCKET/$OSS_PREFIX/" >/dev/null
  if [ -n "$UPLOADS_FILE" ]; then
    ossutil cp -f "$UPLOADS_FILE" "oss://$OSS_BUCKET/$OSS_PREFIX/" >/dev/null
  fi
  log "OSS 同步完成"
else
  log "未配置 LOOM_OSS_BUCKET，仅保留本地备份（异地备份待配置）"
fi

log "全部完成：$(basename "$DB_FILE")${UPLOADS_FILE:+ + $(basename "$UPLOADS_FILE")}"
