#!/usr/bin/env bash
# Loom 服务器侧初始化 / 灾备重建入口（docs/06-工程与基础设施/部署规范化与自动化方案.md §4.2）。
#
# 在仓库（或含 ops/ 的发布目录）根下以 root 执行：
#   bash ops/bootstrap.sh
# 可选环境变量：
#   LOOM_ROOT=/opt/loom              目标根目录
#   LOOM_PUBLIC_HOST=39.106.61.71   提供则渲染 nginx 站点模板（先备份现有配置）；不提供则跳过 nginx
#   LOOM_OPS_DIR=<path>              ops 目录（默认脚本所在目录）
#
# 本脚本幂等、不覆盖真实密钥：.env / docker-compose.override.yml 由运维单独准备。
# 前置（按 ECS 部署记录装好）：Docker、nginx、Node 22、pnpm 9、docker 容器 loom-db 已运行。
set -Eeuo pipefail

ROOT="${LOOM_ROOT:-/opt/loom}"
SHARED="$ROOT/shared"
RELEASES="$ROOT/releases"
BIN="$SHARED/bin"
OPS_DIR="${LOOM_OPS_DIR:-$(cd "$(dirname "$0")" && pwd)}"
REPO_DIR="$(cd "$OPS_DIR/.." && pwd)"
PUBLIC_HOST="${LOOM_PUBLIC_HOST:-}"

log() { echo "[loom-bootstrap] $*"; }
warn() { echo "[loom-bootstrap][warn] $*" >&2; }
fail() { echo "[loom-bootstrap][error] $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "需要 root 执行"
[ -d "$OPS_DIR" ] || fail "找不到 ops 目录：$OPS_DIR"

install_atomic() {
  local src="$1" dst="$2" tmp
  tmp="$(dirname "$dst")/.$(basename "$dst").tmp.$$"
  cp "$src" "$tmp"
  # 脚本 755，其余 644
  case "$dst" in
    *.sh|*/loom-deploy) chmod 755 "$tmp" ;;
    *) chmod 644 "$tmp" ;;
  esac
  mv -f "$tmp" "$dst"
}

# ── 1. 目录布局 ──────────────────────────────────────────────────────
mkdir -p "$SHARED/bin" "$SHARED/data/uploads" "$SHARED/backups" "$SHARED/logs" "$RELEASES"
chmod 755 "$SHARED" "$SHARED/bin" "$SHARED/data" "$SHARED/data/uploads" "$SHARED/logs"
chmod 700 "$SHARED/backups"
log "目录布局已就绪：$SHARED / $RELEASES"

# ── 2. 脚本入库副本 ──────────────────────────────────────────────────
install_atomic "$OPS_DIR/deploy/release.sh" "$BIN/loom-deploy"
install_atomic "$OPS_DIR/deploy/smoke.sh" "$BIN/smoke.sh"
install_atomic "$OPS_DIR/backup/backup.sh" "$BIN/backup.sh"
install_atomic "$OPS_DIR/backup/verify-restore.sh" "$BIN/verify-restore.sh"
install_atomic "$OPS_DIR/monitor/alert-lib.sh" "$BIN/alert-lib.sh"
install_atomic "$OPS_DIR/monitor/health-check.sh" "$BIN/health-check.sh"
install_atomic "$OPS_DIR/monitor/check-disk.sh" "$BIN/check-disk.sh"
log "部署/备份/监控脚本已安装到 $BIN"

# ── 3. systemd unit ──────────────────────────────────────────────────
for unit in "$OPS_DIR"/systemd/*.service "$OPS_DIR"/systemd/*.timer; do
  [ -f "$unit" ] || continue
  install_atomic "$unit" "/etc/systemd/system/$(basename "$unit")"
done
systemctl daemon-reload
systemctl enable loom-backup.timer loom-health-check.timer loom-disk-check.timer >/dev/null
log "systemd unit 已安装并启用 backup / health-check / disk-check 定时器"

# ── 3.1 journald 持久化与容量上限 ────────────────────────────────────
mkdir -p /etc/systemd/journald.conf.d
install_atomic "$OPS_DIR/systemd/journald-loom.conf" /etc/systemd/journald.conf.d/loom.conf
systemctl restart systemd-journald
log "journald 持久化配置已安装（Storage=persistent、SystemMaxUse=500M、保留 14 天）"

# ── 4. docker compose 文件 ───────────────────────────────────────────
if [ -f "$REPO_DIR/docker-compose.yml" ]; then
  install_atomic "$REPO_DIR/docker-compose.yml" "$SHARED/docker-compose.yml"
  log "已同步 docker-compose.yml 到 $SHARED"
else
  warn "未找到 $REPO_DIR/docker-compose.yml，跳过 compose 基础文件同步"
fi
if [ ! -f "$SHARED/docker-compose.override.yml" ]; then
  install_atomic "$OPS_DIR/compose/docker-compose.override.example.yml" "$SHARED/docker-compose.override.example.yml"
  warn "缺少 $SHARED/docker-compose.override.yml（含数据库密码的真值文件）：请按 example 模板手工创建后重启 loom-db"
else
  chmod 600 "$SHARED/docker-compose.override.yml"
fi

# ── 5. 环境变量文件权限检查 ──────────────────────────────────────────
if [ -f "$SHARED/.env" ]; then
  chmod 600 "$SHARED/.env"
  log "$SHARED/.env 已存在，权限保持 600（不覆盖内容）"
else
  warn "缺少 $SHARED/.env：请以 .env.local.example 为模板创建，填生产必需项后 chmod 600"
fi

# ── 6. nginx 模板渲染（显式提供公网地址时才动现有配置）───────────────
if [ -n "$PUBLIC_HOST" ]; then
  target="/etc/nginx/sites-available/loom"
  mkdir -p /etc/nginx/sites-available /etc/nginx/sites-enabled
  if [ -f "$target" ]; then
    backup="$target.bak.$(date +%Y%m%d-%H%M%S)"
    cp "$target" "$backup"
    log "现有 nginx 配置已备份：$backup"
  fi
  sed "s/__PUBLIC_HOST__/$PUBLIC_HOST/g" "$OPS_DIR/nginx/loom.conf" > "$target"
  ln -sfn "$target" /etc/nginx/sites-enabled/loom
  nginx -t
  systemctl reload nginx
  log "nginx 站点已渲染（server_name=$PUBLIC_HOST）并 reload"
else
  log "未提供 LOOM_PUBLIC_HOST，跳过 nginx 配置渲染（现有配置保持不变）"
fi

# ── 7. 启用 web/worker（仅在已有 current release 时）─────────────────
if [ -L "$ROOT/current" ] || [ -d "$ROOT/current" ]; then
  systemctl enable loom-web loom-worker >/dev/null
  log "已启用 loom-web / loom-worker（如未运行请 systemctl restart loom-web loom-worker）"
else
  warn "尚无 $ROOT/current，未启用 loom-web/loom-worker；发布第一份 release 后再启动"
fi

log "完成。常用：loom-deploy status / loom-deploy release <sha> --tar <tar> / loom-deploy rollback"
