# 阿里云 ECS 部署与运维记录

> 状态：**服务已上线，魔法链接经 QQ 邮箱 SMTP 发信已打通**（`POST /api/auth/magic-link` 200，2026-12-21 23:22），
> 反代后登录跳转指向 localhost 已修（`87956a2`，2026-12-21 23:48）；公网剪藏失败细分（A）+ 提取加固 +
> 扩展端正文提取（方案 B）已于 2026-12-22 12:02 上线（`06cf34d`，`STAGE7` 构建 0 失败）；网页剪藏整体优化
> （批次 1/2/3/5）+ 信息卡原文域名链接 + 正文链接样式已于 2026-12-22 14:48 上线（`ea93d1b`，`STAGE8` 构建 0 失败）；
> 部署规范化 P1 已上线（2026-12-22 21:05，release `20261222-204156-7b8b3a6`）：`/opt/loom/{shared,releases,current}`
> 布局 + `loom-deploy` 脚本 + `/api/health`，人工 SSH 发布与回滚演练均通过；P2 服务器受限用户/密钥与
> `deploy.yml` 就绪（待 GitHub Secrets 首次实测）；P3 监控告警与 journald 持久化已启用（2026-12-22）。
> 待浏览器人工验证、浏览器扩展 0.2.0 本机重载实测；每日备份 timer 与首次恢复演练已就绪（2026-12-22）。
> 本页是部署状态的唯一快照——每完成一步更新 §3 清单；
> 恢复任务时先读 §6「续作指南」。部署形态的取舍理由见
> [`自托管与SaaS部署方案.md`](./自托管与SaaS部署方案.md)，安全底线见
> [`上线前准备方案.md`](./上线前准备方案.md)。
>
> 记录日期：2026-12-21（2026-12-22 更新）。

---

## 1. 服务器与访问

| 项 | 值 |
| --- | --- |
| 实例 | `i-2zecqbfm8aohqm9creu8Z`（控制台名 `iZ2zecqbfm8aohqm9creu8Z`），华北2（北京） |
| 规格 | 经济型 e `ecs.e-c1m1.large`：2 vCPU / 2 GiB / 3M 固定带宽 / 40G ESSD Entry |
| 系统 | Ubuntu 24.04.5 LTS |
| 公网 IP | `39.106.61.71`（主私网 `172.26.188.2`） |
| 计费 | 99 元/年（2026-12-21 购），到期 **2027-12-21**；续费同价锁至 2029-03-31，手动续费 |
| SSH | `root` + 密钥 `C:\Users\Lenovo\.ssh\loom_ecs`（ed25519；控制台密钥对名 `loom-ecs`，已绑定）；密码登录已禁用 |
| 安全组 | `sg-2ze53jt6fur3l89fa21c`：保留 22 / 80 / 443 / ICMP；宝塔遗留规则（5000、3000、16500、6379、8888、39000/40000、3389）**已删部分，剩余待确认清完** |
| swap | `/swapfile` 4G（已写 fstab，开机自启）——2G 内存跑构建的兜底 |

连接命令（本机 Git Bash）：

```bash
ssh -i ~/.ssh/loom_ecs root@39.106.61.71
```

## 2. 部署布局

```
公网:80 → nginx（反代，SSE 关缓冲）→ 127.0.0.1:3000  next start（loom-web.service）
                                      agent worker（loom-worker.service，独立进程）
                                      Docker: pgvector/pgvector:pg18（loom-db，仅 127.0.0.1:5433）
```

| 组件 | 位置 / 说明 |
| --- | --- |
| 代码 | `/opt/loom/releases/<ts>-<sha7>/`（保留最近 3 份），`current` 软链指向当前版本。线上为 release `20261222-213618-80ff69a`（commit `80ff69a…`，P3；2026-12-22 21:36 由 GitHub Actions 首次自动发布成功）；更新走本机 `pnpm deploy:local deploy` 或 Actions `deploy.yml`（§5），服务器仍不能直连 GitHub（tar 由本机/Actions 传入） |
| 数据与配置 | `/opt/loom/shared/`：`.env`（chmod 600，含 `LOOM_DATA_DIR=/opt/loom/shared/data`）、`docker-compose.override.yml`、`data/uploads`、`backups/`、`logs/`、`bin/`（`loom-deploy`/`smoke.sh`/`backup.sh`/`verify-restore.sh`）、`deploy-log.ndjson`、`git-history/`（旧 git 仓库） |
| 数据库 | 仓库 `docker-compose.yml`（同步到 `shared/docker-compose.yml`）+ 服务器本地 `shared/docker-compose.override.yml`（强随机密码、端口改绑 `127.0.0.1:5433`，override 用 `!override` 替换端口）；数据在 named volume `loom-pgdata` |
| 环境变量 | `/opt/loom/shared/.env`（chmod 600），清单见 §4 |
| 进程常驻 | systemd `loom-web`（`WorkingDirectory=/opt/loom/current`、`EnvironmentFile=/opt/loom/shared/.env`、`pnpm start -H 127.0.0.1 -p 3000`）/ `loom-worker`（`pnpm agent:worker`），enabled + active |
| 备份 | systemd `loom-backup.timer`（每日 03:30 + 抖动，enabled）→ `shared/bin/backup.sh` → `shared/backups/`（本地保留 7 份；OSS 待配）；恢复演练 `shared/bin/verify-restore.sh` |
| 监控告警 | `loom-health-check.timer`（每 5 分钟探 `/api/health`，连续 2 次失败告警）、`loom-disk-check.timer`（每小时，根分区 ≥85% 告警）均 active；告警邮件复用 `src/lib/mail.ts`（发到 `SMTP_USER`，可在 `shared/monitor.env` 设 `LOOM_ALERT_TO`）；journald 持久化（500M/14 天）；状态在 `shared/monitor-state/` |
| 部署账号/CI | `loom-deploy` 系统用户（锁密码、docker 组、sudoers 仅允许 `systemctl restart loom-web loom-worker`），`/opt/loom` 归属它；专用 ed25519 密钥公钥已装其 `authorized_keys`；GitHub Actions `.github/workflows/deploy.yml` 已入库（手动触发；自动触发门控 `vars.LOOM_AUTO_DEPLOY=true`），**待配 GitHub Secrets 后首次实测** |
| 反代 | nginx 1.24（apt 版），站点 `/etc/nginx/sites-available/loom`（软链到 sites-enabled，default 已删）：80 → 127.0.0.1:3000，SSE 关缓冲、WebSocket Upgrade、读/写超时 300s、`client_max_body_size 64m`。无域名暂只 HTTP:80，域名备案后加 certbot HTTPS |
| 工具链 | Node v22.24.0（npmmirror tarball 装到 /usr/local）、pnpm 9.10.0（corepack，registry=npmmirror）、Docker 29.1.3 + Compose 2.40.3（apt 版）、Prisma 引擎走 npmmirror 镜像 |

选 nginx 而非 Caddy 的原因：apt 源走阿里云内网镜像稳定；无域名阶段 Caddy 的自动证书优势用不上，
域名就绪后 certbot（apt）同样自动续期。

## 3. 状态清单（2026-12-22 21:10 更新）

**已完成**

- [x] 购机（99 元 e 实例）、密钥对导入绑定、实例重启
- [x] 安全组放行 22/80/443（遗留危险规则删除**待确认清完**）
- [x] 4G swap、Docker、nginx、git、Node 22、pnpm 9
- [x] 代码上服务器（bundle 方式，commit 4977eb3）
- [x] `pnpm install`（4m10s）+ pgvector 容器 healthy + `prisma migrate deploy`
      （Docker Hub 直连 ETIMEDOUT → daemon.json 加内地镜像源后拉取成功）
- [x] `pnpm build` 成功（2026-12-21 18:58；`NODE_OPTIONS=--max-old-space-size=1536 taskset -c 0`
      + setsid 脱离会话，共 839s：编译 11.6min + 类型检查；前两次失败原因见 §7）
- [x] 百炼 key 写入 `.env`（4 个 `CUSTOM_OPENAI_*` 变量齐全，key 不回显）
- [x] systemd 单元 `loom-web` / `loom-worker`（enabled + active，开机自启）
- [x] nginx 站点配置生效（`nginx -t` ok；80 → 127.0.0.1:3000；3000/5433 仅 127.0.0.1 监听）
- [x] 冒烟：`127.0.0.1:3000/` 200、`http://39.106.61.71/` 200（公网 curl 200）、`/login` 200；
      DB 容器 healthy
- [x] 数据库 schema 补齐：`migrate deploy` 后仍缺 5 列（`AgentTask.attempts/priority/leaseOwner`、
      `AgentProposal.editedAtReview/rejectReason`，B2/B4 改 schema 漏迁移）→ 空库 `prisma db push`
      + 仓库补迁移 `20261221120000_agent_task_retry_and_proposal_review`，服务器
      `migrate resolve --applied` 标记（`migrate status` = up to date）；worker 重启后正常 listening
- [x] 二次部署（2026-12-21 20:00，commit `99c1619`）：默认外观色板改**玄墨**
      （`DEFAULT_PALETTE_ID = graphite`，赭金退回恒等基表；匿名/无偏好 SSR+客户端均注入玄墨覆写）——
      受限构建 939s + 重启 + 冒烟 200，SSR 首页 `loom-appearance` 覆写 `--primary:220 35.2% 34.8%`
- [x] QQ 邮箱 SMTP 发信上线（2026-12-21 23:22）：代码含 `src/lib/mail.ts`（`b3f2179`）随 `3b9acc6`
      受限构建（`STAGE5`，1002s）生效；授权码从本机临时文件经 stdin 注入 `/opt/loom/.env`
      （`SMTP_HOST` / `SMTP_USER` / `SMTP_PASS`，key 不回显，改前备份 `/root/loom.env.bak.*`），
      **`MAGIC_LINK_LOG` 已删**；重启后日志 `[loom] extension registry loaded` 无 env 告警
- [x] 修复 `Verification.value` 唯一索引导致同邮箱二次请求魔法链接 500（P2002）：schema 去 `@unique`
      + 迁移 `20261221153000_verification_value_drop_unique`（`bd657cb`）→ 服务器 `prisma migrate deploy`
      （25 个迁移 up to date）+ `prisma generate` + 清过期 Verification 行；重测 `POST /api/auth/magic-link`
      → **200 `{"status":true}`**，新 Verification 行入库、日志无错（QQ SMTP 已受理发信）
- [x] 修复反代后跳转指向内网地址（2026-12-21 23:48，commit `87956a2`，`STAGE6` 991s）：
      middleware 与 RSC `redirect()` / `permanentRedirect()` 改按请求头推导对外 origin（§7）；
      公网冒烟：`/c/new` 无 cookie → `http://39.106.61.71/login?next=%2Fc%2Fnew`，
      `/tasks`（失效 cookie）→ `http://39.106.61.71/today?view=all`，`/docs` → `http://39.106.61.71/docs/wiki`，
      `/` 与 `/login` 200；`/c/new` 补真实会话校验（与 `/c/[id]` 一致）
- [x] 剪藏修复 + 方案 B 上线（2026-12-22 12:02，commit `06cf34d`，`STAGE7` 受限构建 `BUILD_EXIT=0`）：
      含 A 失败细分（`wiki.clip` 事件加 `httpStatus`/`errorCode` + 中文提示）、P0 提取加固
      （`$RC` 流式隐藏壳放行、`<article>/<main>` 优先、JSON-LD 回退）、P1/P2 评估文档、
      方案 B 扩展端页内正文提取（扩展新菜单「剪藏当前页正文到 Loom」；`/api/external/inbox`
      支持 `contentFormat: "html"`；标题上限统一 `TITLE_MAX_CHARS = 60`）。无 schema/依赖变更，
      未跑 `pnpm install`；bundle `git reset --hard` 后受限构建（12:01 完成）→ 重启 `loom-web`/`loom-worker`。
      冒烟：本机 `127.0.0.1:3000/`、`/login` 200；公网 `/` `/login` 200；`/c/new` → `http://39.106.61.71/login?next=%2Fc%2Fnew`，
      `/docs` → `http://39.106.61.71/login?next=%2Fdocs`；无鉴权 `POST /api/external/inbox`、`/api/wiki/clip` 均 401；
      `loom-db` healthy；日志 `[loom] extension registry loaded` 无报错；服务端 chunk 已含
      `html_too_large`/`html_empty`/`外部剪藏`/`域名解析失败`/`$RC` 等新字符串（新代码确认在线上）

- [x] 剪藏整体优化 + 文档阅读体验上线（2026-12-22 14:48，commit `ea93d1b`，`STAGE8` 受限构建
      `BUILD_EXIT=0`，约 23 分钟）：网页剪藏方案批次 1/2/3/5（阈值分层 `5MB/2M/512K` + charset 解码 +
      `page_too_large`/`content_too_large` 拆分；Turndown 图注拆段/脚本移除/语言边界；HTML 层图片本地化进
      附件 + 删稿附件清理 + `doc.delete`；交互图降级提示 + 扩展 `embeddedCount`）；文档信息卡外部来源显示
      **域名 + 打开原文 ↗**（仅 http/https）；BlockNote 正文链接补回下划线 + hover 主题色。无 schema/依赖变更，
      未跑 `pnpm install`/`migrate`；bundle → `git reset --hard` → 受限构建 → 重启 `loom-web`/`loom-worker`。
      冒烟：本机 `127.0.0.1:3000/`、`/login` 200；公网 `/`、`/login` 200；公网 `/c/new` → `http://39.106.61.71/login?next=%2Fc%2Fnew`，
      `/docs` → `http://39.106.61.71/login?next=%2Fdocs`；无鉴权 `POST /api/external/inbox`、`/api/wiki/clip` 均 401；
      `loom-db` healthy；worker `agent.worker listening`；服务端产物已含 `page_too_large` / `bn-editor a` / `embeddedCount`

- [x] 部署规范化 P0（2026-12-22，详见 [`部署规范化与自动化方案.md`](./部署规范化与自动化方案.md) §十）：
      最小 ESLint + CI 补 `lint` / `ext:typecheck` / `ext:build` / 迁移一致性检查 + 定时全量回归；
      `/api/health` 与 `pnpm env:check`（代码入库，health 待随下次发布上线）；备份脚本与 systemd timer
      安装到 `/opt/loom/shared/bin/` 与 `/etc/systemd/system/loom-backup.{service,timer}`（enabled），
      首次手动备份成功（`/opt/loom/shared/backups/loom-db-20261222-202454.dump`，104K），
      恢复演练通过（备份还原到临时库校验 `_prisma_migrations=25 User=1 Conversation=3 Document=1` 后清理）。

- [x] 部署规范化 P1（2026-12-22 21:05，详见 [`部署规范化与自动化方案.md`](./部署规范化与自动化方案.md) §十）：
      `ops/` 配置与 `loom-deploy`/`smoke.sh`/`bootstrap.sh` 入库；服务器迁移到 `shared/releases/current`
      布局（基线 release `20261222-204113-baseline-ea93d1b9`，旧 unit/nginx 备份 `/root/p1-backup/`）；
      `LOOM_DATA_DIR=/opt/loom/shared/data` 写入 `shared/.env` 并随进程生效；首次用 `loom-deploy` 人工 SSH
      发布 `7b8b3a67…` 成功（release `20261222-204156-7b8b3a6`，构建 1391s，health sha 匹配，冒烟含公网通过）；
      回滚演练：默认 `rollback` 切回基线（旧版按首页/登录页 200 判定）→ 显式 `rollback <新 release>` 切回新版本，
      两次均记入 `shared/deploy-log.ndjson`；当前公网 `/api/health` 200。

- [x] 部署规范化 P2（2026-12-22，服务器与 workflow 就绪）：`loom-deploy` 用户 + sudoers 白名单 +
      docker 组 + 专用部署密钥（本机 `~/.ssh/loom_deploy`）；`release.sh` 非 root 走 `sudo -n`。
      以 `loom-deploy` 实测 `status`、rollback 到基线、切回当前版本全部通过（记录 `operator:"loom-deploy"`）。
      `deploy.yml` 入库（`workflow_dispatch` + 受 `vars.LOOM_AUTO_DEPLOY` 门控的 `workflow_run`）。
      **待人工**：配 4 个 GitHub Secrets（`DEPLOY_HOST`/`DEPLOY_USER`/`DEPLOY_SSH_KEY`/`DEPLOY_KNOWN_HOSTS`）→
      手动跑一次 Deploy 发布/回滚 → 置 `LOOM_AUTO_DEPLOY=true`（可选 `LOOM_PUBLIC_URL`）。

- [x] 部署规范化 P3（2026-12-22）：journald 持久化（`/etc/systemd/journald.conf.d/loom.conf`，500M/14 天）；
      `loom-health-check.timer`（每 5 分钟）与 `loom-disk-check.timer`（每小时，阈值 85%）已 enabled + active；
      告警发信复用应用 `src/lib/mail.ts`（`scripts/send-alert.ts` + `shared/bin/alert-lib.sh`），
      已实测发信成功（`smtp`，收件人回退 `SMTP_USER`）；当前线上 release 已补入 `scripts/send-alert.ts`
      （下一版发布原生包含）；`loom-deploy` 与文档同步收尾。

**待做（按序）**

- [ ] 剪藏线上人工实测：本机 `pnpm ext:build` → `chrome://extensions` 重新加载扩展（0.2.0）→
      删库里旧的 explainx / liquid 坏草稿 → 重剪两个验证链接（预期图片本地化、图注拆段、交互图提示、
      右侧信息卡可点域名原文）；公网服务端直接剪藏掘金预期 HTTP 444 + 引导用扩展菜单
- [ ] 浏览器人工验证：打开 `http://39.106.61.71` → 输邮箱 → QQ 邮箱（含垃圾箱）收「登录 Loom」邮件
      （5 分钟内有效）→ 点链接登录 → 聊天选「自定义 OpenAI-兼容」模型（qwen-flash / qwen-plus）发一条 → 存文档
- [ ] 安全组遗留规则清完确认（3000/6379/8888/16500/39000-40000/3389/5000）（需阿里云控制台/凭证，本机无法代做）
- [ ] CI 首次跑绿 + 分支保护：推送 GitHub 后确认 Actions 的 `CI / check` 通过，
      再到仓库 Settings → Branches 给 `main` 勾 Require status checks = `check`（需 GitHub 登录，本机 gh 未登录）
- [ ] OSS 异地备份：建独立桶后在 `/opt/loom/shared/backup.env` 配 `LOOM_OSS_BUCKET`（及 `LOOM_OSS_PREFIX`），
      确认服务器安装 `ossutil` 并配置凭证，手动跑一次 `systemctl start loom-backup` 验证同步
- [ ] CD 首次实测：仓库 Secrets 配 `DEPLOY_HOST=39.106.61.71`、`DEPLOY_USER=loom-deploy`、
      `DEPLOY_SSH_KEY`（本机 `~/.ssh/loom_deploy` 私钥）、`DEPLOY_KNOWN_HOSTS`
      （`39.106.61.71 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDwozIONNReu6ZLCk3trdEuXZO1YZiOb/nLx0wVtx7od`）；
      手动 Run workflow `Deploy` 发布一次 + 回滚一次；验证后加 Variable `LOOM_AUTO_DEPLOY=true`
      （可选 `LOOM_PUBLIC_URL=http://39.106.61.71`）切自动部署
- [ ] 可选：配一个外部 uptime 监控（整机不可达时本机 timer 无法发信），探测 `http://39.106.61.71/api/health`
- 说明：当前线上 release `20261222-204156-7b8b3a6` 已手动补入 `scripts/send-alert.ts`（使 P3 告警立即可用），
  下次发布/release 将原生包含该文件；旧基线回滚时告警邮件会降级为仅日志。

**长期项（不阻塞当前部署）**

- [ ] 买域名 + ICP 备案（1~3 周，ECS 带备案服务码）
- [ ] Resend 注册 + 域名验证 → 配 `RESEND_API_KEY` / `MAGIC_LINK_FROM` → **删掉 `MAGIC_LINK_LOG`**
- [ ] 域名解析 + certbot HTTPS → `BETTER_AUTH_URL` 改 `https://域名`
- [ ] 同学开放注册（依赖上一项）

**已拍板的决定**

- 本机数据**不迁移**（2026-12-21），服务器从空库起步。
- 学生 300 元券 → 百炼推理额度（不叠 99 元购机款）。
- `MAGIC_LINK_LOG=1` 为知情临时降级（部署方案 §3.1 演示模式），域名+Resend 就绪即移除。
- 公网默认外观色板 = **玄墨**（2026-12-21 20:00 上线；代码 `DEFAULT_PALETTE_ID = "graphite"`，赭金是恒等基表色板）。

## 4. 环境变量现状（/opt/loom/.env）

| 变量 | 现状 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | ✅ 已配 | `postgresql://postgres:<随机>@127.0.0.1:5433/loom?schema=public` |
| `BETTER_AUTH_SECRET` | ✅ 已配 | 服务器生成一次，**永不更换**（换=全员掉线） |
| `BETTER_AUTH_URL` | ✅ `http://39.106.61.71` | 域名上线后改 `https://域名`，否则登录被当跨站拦 |
| `MAGIC_LINK_LOG` | ❌ 已删（2026-12-21 23:00） | SMTP 配好后移除（期间捞链接：`journalctl -u loom-web --no-pager \| grep 魔法链接 \| tail -5`）；重启日志无 env 告警 |
| `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS`（`SMTP_PORT` 可省=465） | ✅ 已配（2026-12-21 23:00） | QQ 邮箱过渡通道（nodemailer）；`SMTP_HOST=smtp.qq.com`，`SMTP_PASS` 为授权码；`MAGIC_LINK_FROM` 未配（默认 `Loom <SMTP_USER>`，QQ 要求 From 地址 = 登录账号） |
| `RESEND_API_KEY` / `MAGIC_LINK_FROM` | ❌ 未配 | 正式通道（域名 + Resend）；与 SMTP 同时配时 Resend 优先 |
| `CUSTOM_OPENAI_*` | ✅ 已配 4 项 | `API_KEY` / `BASE_URL` / `MODELS=qwen-flash,qwen-plus` / `SUPPORTS_TOOLS=1`；接法见 §4.1，已执行完毕 |

### 4.1 百炼接入（key 不进聊天/不进仓库）

1. 本机建临时文件（如 `D:\keys\bailian.env`），内容**仅一行**：
   `CUSTOM_OPENAI_API_KEY=sk-你的key`
2. 由 Agent 以 stdin 追加进服务器 `.env`（key 不回显），并补三行：
   ```
   CUSTOM_OPENAI_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
   CUSTOM_OPENAI_MODELS=qwen-flash,qwen-plus
   CUSTOM_OPENAI_SUPPORTS_TOOLS=1
   ```
   （模型列表逗号分隔，见 `src/lib/llm/providers/openai-compatible.ts`；qwen 兼容模式支持
   tool calling，故声明 =1，网关不认时 tool-gate 会自动去工具重试。）
3. `systemctl restart loom-web loom-worker`，浏览器选「自定义 OpenAI-兼容」模型聊天验证。
4. 删除本机临时文件。百炼控制台开「免费额度用完即停」防误扣；300 元券抵推理费。

> Auto 语义（2026-12-26 起）：默认模型由服务端算——**第一个配好 Key 的供应商的第一个模型**。
> 公网只配了 `CUSTOM_OPENAI_*`（`MODELS=qwen-flash,qwen-plus`）时，Auto 就落在 `qwen-flash`，
> 不需要额外配 DeepSeek Key，也不需要在代码里改默认值。

### 4.2 QQ 邮箱 SMTP 发魔法链接（无域名过渡通道，2026-12-21）

代码侧：`src/lib/mail.ts` 是唯一发信出口（Resend 优先 → SMTP 三件套 → 日志/跳过），
魔法链接与协作摘要共用；`SMTP_PORT` 默认 465（SSL）。代码上线后才能配后续步骤。

1. QQ 邮箱网页版 → 设置 → 账户 → 开启「POP3/SMTP 服务」，按提示验证后生成**授权码**
   （不是 QQ 登录密码）。
2. 授权码不进聊天/不进仓库：本机建临时文件 `D:\keys\qq-smtp.env`，内容两行：
   ```
   SMTP_USER=你的QQ号@qq.com
   SMTP_PASS=授权码
   ```
   由 Agent 以 stdin 追加进 `/opt/loom/.env`（不回显），并补一行：
   ```
   SMTP_HOST=smtp.qq.com
   ```
   （`SMTP_PORT` 可省，默认 465；`MAGIC_LINK_FROM` 可省，默认 `Loom <SMTP_USER>`；
   QQ 邮箱要求 From 的地址部分与 `SMTP_USER` 一致，否则发信被拒）
3. **删掉 `.env` 里的 `MAGIC_LINK_LOG=1`**，然后 `systemctl restart loom-web`。
4. 打开 `http://39.106.61.71` 输任意邮箱 → 查收邮件（垃圾箱也看一眼）→ 点链接登录。
   发不出去先看 `journalctl -u loom-web -n 80 --no-pager`（SMTP 错误带返回码）。
5. 删除本机临时文件。以后 Resend + 域名就绪，配上 `RESEND_API_KEY` 即自动接管（优先于 SMTP）。

> 实施记录（2026-12-21 23:22）：步骤 1–4 已完成——授权码 stdin 注入、`MAGIC_LINK_LOG` 已删、
> `loom-web` 重启后 `POST /api/auth/magic-link` 返回 200；待人工确认收信后删本机临时文件。

## 5. 日常运维

```bash
# 状态与日志
systemctl status loom-web loom-worker --no-pager
docker ps                                   # loom-db 应 healthy
journalctl -u loom-web -f                   # 应用日志（[loom] 事件）
journalctl -u loom-worker -f                # worker 日志

# 重启
systemctl restart loom-web loom-worker

# 更新代码（本机一键；需本机 ~/.ssh/loom_deploy，默认走受限账号 loom-deploy）
# deploy 只发布已提交的 commit（默认 HEAD）；会自动打包上传、轮询远端日志、打印 health
pnpm deploy:local deploy            # 发布当前 HEAD
pnpm deploy:local deploy <sha>      # 发布指定 commit
pnpm deploy:local status            # 当前版本 / releases / 服务 / 公网 health
pnpm deploy:local logs              # 最近发布记录（deploy-log.ndjson）
pnpm deploy:local rollback          # 回滚上一版本；rollback <release-id> 指定切回

# 服务器端等价手工命令（CI 与本地脚本最终都调用它；约 20+ 分钟）
setsid nohup env LOOM_PUBLIC_URL=http://39.106.61.71 /opt/loom/shared/bin/loom-deploy release <sha> \
  --tar /tmp/loom-<sha>.tar --source manual > /tmp/deploy.log 2>&1 < /dev/null &
tail -f /tmp/deploy.log

# 发布状态 / 回滚（默认回到上一版本；可显式指定 release-id 切回）
/opt/loom/shared/bin/loom-deploy status
/opt/loom/shared/bin/loom-deploy rollback
/opt/loom/shared/bin/loom-deploy rollback <release-id>

# 数据库备份（已由 loom-backup.timer 每日 03:30 自动执行；手动触发 / 恢复演练）
systemctl start loom-backup.service && journalctl -u loom-backup.service -n 20 --no-pager
bash /opt/loom/shared/bin/verify-restore.sh
```

### 5.1 CI（GitHub Actions，2026-12-21 加入）

`.github/workflows/ci.yml`：push `main`、所有 PR、每日定时与 `workflow_dispatch` 触发（同一 ref 新推送取消上一轮）。
ubuntu-latest + Node 22 + pnpm 9.10（读 `package.json` 的 `packageManager`）+ pnpm store 缓存，`check` job 依次跑：
`pnpm install --frozen-lockfile`（postinstall 自动 `prisma generate`）→ `pnpm typecheck` → `pnpm lint`（最小 ESLint，
error 阻断）→ `pnpm ext:typecheck` → `pnpm ext:build` → `pnpm verify` → 迁移一致性检查（pgvector service 空库
`prisma migrate deploy` + `migrate diff --exit-code`）→ `pnpm build`；定时/手动的 `verify-full` job 额外跑 `pnpm verify:all`。
构建步骤只给占位环境变量（不连库、不含真实密钥——`assertEnv` 只在服务启动时执行）。

- **分支保护（GitHub 网页一次性，仍未做）**：仓库 Settings → Branches（或 Rules）→ 给 `main` 勾
  Require status checks to pass → 选 `check`。之后 PR 必须 CI 全绿才许合并。
- **CD**：`.github/workflows/deploy.yml` 已入库，`workflow_dispatch` 手动触发；`workflow_run` 自动触发由
  仓库 Variable `LOOM_AUTO_DEPLOY=true` 门控（待首次手动实测通过后开启）。服务器使用 `loom-deploy` 受限账号
  + 专用密钥；缺 Secrets 时 workflow 在「配置 SSH」步骤直接报错提示。

## 6. 续作指南（恢复任务先读这节）

1. 读 §3 清单定位断点；`systemctl status loom-web loom-worker` + `docker ps` 核对实际状态
   （清单可能落后于现实，以机器为准）。
2. 按「待做」顺序继续；每完成一项回写 §3。
3. 构建/安装类长任务放后台跑，别占前台会话。
4. 聊天不可用先查 §4：key 是否写入、`MAGIC_LINK_LOG` 是否还在、`BETTER_AUTH_URL` 与访问地址是否一致。
5. 对外口径（README/答辩）引用部署状态时以本页为准，别凭记忆。

## 7. 本次踩坑速记

- 服务器直连 GitHub 失败、gitclone.com 502 → **本机 bundle + scp** 是唯一可靠传码路。
- npmmirror 的 `latest-v22.x` 别名停在 v22.0.0 → 解析 `index.json` 取最新 v22（实装 v22.24.0）。
- Docker Hub 内地直连不稳：compose 起库失败时写 `/etc/docker/daemon.json`
  `registry-mirrors` 列表再重试。
- 2G 内存构建三劫：
  ① 全速 turbopack → swap 风暴整机卡死（SSH banner 超时）→ 控制台强制停止再启动（无数据风险，
  DB 在 volume），改限堆单核；② 限堆 1280 + `taskset -c 0` 仍在中途被杀且无 OOM 痕迹、
  无 `BUILD_RESULT=FAIL`、出现 `/var/run/reboot-required` → **unattended-upgrades** 装完包后
  自动跑 ~130 个安全更新把构建挤死；等升级完 → `reboot` → 再跑；③ 成功配方：
  `NODE_OPTIONS=--max-old-space-size=1536 taskset -c 0 pnpm build` + **setsid 脱离 SSH 会话**
  （日志 `/root/build.log`，结束打 `STAGE3B_DONE` / `BUILD_RESULT=FAIL` 标记），实测 839s。
  判断 unattended-upgrades 在不在跑别看 `pgrep -f unattended-upgrade`（会匹配常驻的
  `unattended-upgrade-shutdown --wait-for-signal`），看 `systemctl list-jobs` 或 dpkg 锁。
- schema 漂移：B2/B4 改 `schema.prisma` 没带 `migration.sql` → 生产 `migrate deploy` 后空库少列，
  worker 轮询报 `column does not exist`。已补迁移 `20261221120000_agent_task_retry_and_proposal_review`
  （纯增列），服务器 `db push` 后 `migrate resolve --applied` 标记。**以后改 schema 必须同时写
  migration.sql**（本机没开 DB 也要手写）。
- Git Bash 的 MSYS 会改写 ssh **参数**里的 URL → 脚本与含 URL 的文本一律走 stdin heredoc。
- QQ 邮箱 SMTP：`SMTP_PASS` 是授权码不是登录密码；From 地址必须与 `SMTP_USER` 一致；
  465 端口走 SSL（`secure: port === 465`），587 走 STARTTLS。
- 控制台「内存优化/宝塔/Docker 一键安装」扩展一律不装，环境全命令行自建。
- 魔法链接二次请求 500（`prisma:error ... Unique constraint failed on the fields: (value)`）：
  项目 schema 曾把 `Verification.value` 设为 `@unique`，但 better-auth 的 value 存的是载荷 JSON
  （`{"type":"magic-link","email":...}`），同邮箱重复请求 value 相同 → P2002。已去唯一 + 迁移
  `20261221153000_verification_value_drop_unique`（`DROP INDEX "Verification_value_key"`）。
  **只改 schema/迁移不碰运行代码时：bundle + `git reset --hard` + `prisma migrate deploy`
  + `prisma generate` + 重启即可，不用等 14 分钟重建。**
- 反代后点「对话」跳到 `http://localhost:3000/login?next=%2Fc%2Fnew`：`next start -H 127.0.0.1 -p 3000`
  时 Next 用绑定地址当请求 initURL（不看 Host 头），middleware 的 `req.nextUrl` 和 RSC 的
  `redirect("/...")` / `permanentRedirect("/...")` 相对路径都会被补成 `http://localhost:3000/...`
  或 `http://127.0.0.1:3000/...`。修复：`src/lib/request-origin.ts` 按 `X-Forwarded-Host`/`Host`
  + `X-Forwarded-Proto` 推导对外 origin；middleware 与全部登录跳转改走 `redirectToLogin` / `publicOrigin`
  （守卫 `verify/request-origin.test.ts` 禁相对路径 redirect）。**nginx 必须保留 `Host` 与
  `X-Forwarded-Proto` 头**（当前站点配置已有）。better-auth 的魔法链接与回跳走 `BETTER_AUTH_URL`，不受影响。
- 公网聊天报 `HTTP 401 Invalid API-key provided`（2026-12-22）：`.env` 里 `CUSTOM_OPENAI_API_KEY`
  与 `CUSTOM_OPENAI_BASE_URL` 被拼在同一行（key 经 stdin 追加时缺结尾换行），实际发出的 Bearer
  令牌末尾多出 `CUSTOM_OPENAI_BASE_URL=https://…`。修复：备份后把该行截断为纯 key（另保留独立的
  `CUSTOM_OPENAI_BASE_URL` 行），`systemctl restart loom-web`，实测上游 200。**注 env 变量时确保每行以换行结尾。**
- 公网剪藏对部分站点会失败：剪藏在服务端 `fetch`，ECS 出口是机房 IP——掘金 444、知乎 403、B 站 412 等
  反爬，海外站超时 / 连接重置；换 UA / 请求头 / 边缘 IP 均无效，本机家庭宽带正常（2026-12-21 实测）。
  问题记录、实测数据、开源对照与 A（失败细分）/ B（扩展端正文提取）/ C 方案见
  `docs/05-对话与Agent/公网剪藏失败分析与改进方案.md`。**A + 提取加固 + 方案 B 已于 2026-12-22 上线（`06cf34d`）**；
  扩展端提取依赖扩展 0.2.0（`activeTab` + `scripting`，点菜单时临时注入，无常驻脚本、无 `host_permissions`），
  需在本机 `pnpm ext:build` 后于 `chrome://extensions` 重载生效，未更新扩展的旧版仍走原服务端路径。