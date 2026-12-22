#!/usr/bin/env bash
# Loom 备份恢复演练（docs/06-工程与基础设施/部署规范化与自动化方案.md §4.6）
#
#   bash ops/backup/verify-restore.sh [dump 文件路径]
#
# 不传路径时取备份目录里最新的 loom-db-*.dump。
# 还原到临时库 loom_restore_test → 校验关键表可读且迁移记录存在 → 删除临时库。
# 演练不断生产中库；全程只读演练，结束后不残留临时库。
set -euo pipefail

BACKUP_ROOT="${LOOM_BACKUP_ROOT:-/opt/loom/shared/backups}"
DB_CONTAINER="${LOOM_DB_CONTAINER:-loom-db}"
DB_USER="${LOOM_DB_USER:-postgres}"
TEST_DB="${LOOM_RESTORE_TEST_DB:-loom_restore_test}"
DUMP="${1:-}"

log() { echo "[loom][restore-drill] $*"; }
fail() { echo "[loom][restore-drill][error] $*" >&2; exit 1; }

if [ -z "$DUMP" ]; then
  DUMP="$(ls -1t "$BACKUP_ROOT"/loom-db-*.dump 2>/dev/null | head -1 || true)"
fi
[ -n "$DUMP" ] && [ -f "$DUMP" ] || fail "找不到可用的数据库备份文件（目录：$BACKUP_ROOT）"
log "使用备份：$DUMP ($(du -h "$DUMP" | awk '{print $1}'))"

command -v docker >/dev/null 2>&1 || fail "未找到 docker"
docker inspect -f '{{.State.Running}}' "$DB_CONTAINER" 2>/dev/null | grep -qx true \
  || fail "数据库容器 $DB_CONTAINER 未运行"

psql_admin() {
  docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 -tAc "$1"
}

cleanup() {
  psql_admin "DROP DATABASE IF EXISTS \"$TEST_DB\";" >/dev/null 2>&1 || true
}
trap cleanup EXIT

cleanup
psql_admin "CREATE DATABASE \"$TEST_DB\";" >/dev/null
log "临时库已创建：$TEST_DB"

log "开始还原（pg_restore）…"
docker exec -i "$DB_CONTAINER" pg_restore -U "$DB_USER" -d "$TEST_DB" --no-owner --no-privileges < "$DUMP"

count_in() {
  docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$TEST_DB" -v ON_ERROR_STOP=1 -tAc "SELECT count(*) FROM \"$1\";"
}

migrations="$(count_in _prisma_migrations)"
users="$(count_in User)"
conversations="$(count_in Conversation)"
documents="$(count_in Document)"

[ "$migrations" -gt 0 ] || fail "_prisma_migrations 为空，备份不可作为可运行库"
log "校验通过：_prisma_migrations=$migrations User=$users Conversation=$conversations Document=$documents"

log "演练完成（临时库将自动删除）"
