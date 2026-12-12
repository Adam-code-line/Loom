# Loom 自托管与 SaaS 部署方案

> 状态：方案

> 记录日期：2026-11-12。定位：说清 Loom 的**部署形态**——自托管现在是怎么实现的、
> 将要怎么实现，以及一条必须明确的主路：**由我一个人部署运营，对外提供 SaaS 服务**，
> 演示对象/用户不承担自托管。
> 部署前的安全与运维底线清单（鉴权、限流、备份、合规）不在这里，见
> [`上线前准备方案.md`](./上线前准备方案.md)；本文只回答"怎么部署、部署成什么形态"。

---

## 一、两种模式，一套代码（先说立场）

**不是让每个使用者都自托管。** 代码里没有任何"单租户假设"需要拆——多用户隔离
（P1，better-auth + ownerId 全链路过滤）在两种模式下行为完全一致，这决定了
"我部署一份、很多人用"和"谁想自己装一份"可以共用同一套代码与迁移路径：

| | 模式 A：自托管 | 模式 B：SaaS（主路） |
| --- | --- | --- |
| 谁部署 | 使用者自己（当前 = 我这台开发机） | **我** |
| 谁用 | 部署者本人（可加几个家人朋友账号） | 演示对象、内测用户 |
| 数据在哪 | 本地 PostgreSQL，数据不出本机 | 我托管的 PostgreSQL |
| 登录邮件 | 日志转发（临时）/ Resend | Resend（正式域名） |
| 定位 | 长期保留的能力（个人资产本地化） | **对外服务的主形态** |

原则两条：

1. **SaaS 是主路，自托管是能力**。对外提供的是我部署好的实例——用户打开网址、
   邮箱登录即用；自托管是给"数据不想出本机"的场景预留的，不要求每个用户会装。
2. **同一套环境变量驱动两种模式**，不写"部署模式开关"代码分支——差异只在
   `DATABASE_URL` / 发信变量 / `BETTER_AUTH_URL` 指向哪里（见 §四对照表）。

---

## 二、模式 A：自托管（已实现）

当前实现（就是本仓库在本机的跑法）：

| 环节 | 现状 |
| --- | --- |
| 数据库 | 本机 PostgreSQL 18（Windows 服务 `postgresql-x64-18`，开机自启），Prisma 15 张表；连接串在 `.env` 的 `DATABASE_URL`（Prisma CLI 只读 `.env`，不放 `.env.local`，见 `docs/06-工程与基础设施/技术难点与踩坑记录.md` §11.5） |
| 表结构 | `pnpm db:migrate`（交互）/ `prisma migrate deploy`（非交互，CI/部署用这条路） |
| 应用 | Node ≥ 20；`pnpm install`（postinstall 自动 `prisma generate`）→ `pnpm build` → `pnpm start` |
| 登录 | better-auth + 邮箱魔法链接。**开发环境**链接直接打在服务端日志（点开即登录）；`RESEND_API_KEY` 未配时生产环境启动即拦（`env.ts` assertEnv） |
| 隔离 | 全部路由与 RSC 页面按登录用户过滤，静态守卫（`verify/auth-guard.test.ts`）防新路由漏闸 |
| 演示兼容 | 一个 API Key 都不配也能跑（离线演示 Provider），自托管者可以先零成本体验再填 Key |

**将要怎么实现（把"我会装"变成"别人也能装"）**：

| 步骤 | 内容 | 触发条件 |
| --- | --- | --- |
| 1. Docker Compose | `app` + `db` 两个服务，`entrypoint` 先跑 `prisma migrate deploy` 再 `next start`；`.env.example` 列全必需变量（`DATABASE_URL` / `BETTER_AUTH_SECRET` / `BETTER_AUTH_URL` / 至少一个 LLM key）。**db 服务已提前落地（2026-11-14）**：根目录 `docker-compose.yml` 就是本地开发库（`pgvector/pgvector:pg18`），自托管时补 `app` 服务即可 | app 服务：出现第一个外部自托管需求时 |
| 2. 升级脚本 | `pnpm demo` 前半段（密钥持久化 → 迁移 → 构建）抽成 `scripts/upgrade.ps1`，镜像更新时数据不动 | 同上 |
| 3. 打包分发 | 镜像推 registry + README 一段 `docker compose up -d` 即完成 | 有人真的要装时 |

> 刻意不提前做：现在没有第二个自托管用户，Docker 化是纯搬运（代码零改动），
> 等需求出现再做，避免维护两套没人用的部署物。

---

## 三、模式 B：SaaS（主路，分两步走）

### 3.1 第一步：临时演示（已实现）

`pnpm demo`（`scripts/demo.ps1`）——本机起 `next start` + Cloudflare 快速隧道出公网链接：

- 前置只有一项：装 cloudflared（`winget install Cloudflare.cloudflared`）；
- 登录送达两种模式：`MAGIC_LINK_LOG=1` 日志转发（脚本把链接实时捞到窗口，复制发给观众）
  或 Resend 正式发信；
- 脚本自动完成：密钥持久化 → `migrate deploy` → 构建 → 起隧道 → 带 `BETTER_AUTH_URL`
  （必须跟隧道域名走，否则登录被当跨站拦掉）→ 起服务 → 开浏览器；
- **边界**：链接随机、关机即失效、限流是单机内存版、无 SLA——只配"给别人看效果"，
  **不是持续运营的服务**。

### 3.2 第二步：正式 SaaS（将要实现，按此路线）

把 §3.1 的前半段原样保留，只换"出口"：

| 事项 | 做法 | 状态 |
| --- | --- | --- |
| 承载 | 云托管（Zeabur / 腾讯云云托管等单实例容器），复用 demo 的迁移与密钥逻辑 | ⬜ |
| 域名 + HTTPS | 托管平台自带；`BETTER_AUTH_URL` 指向正式域名（better-auth 以它为受信 origin） | ⬜ |
| 数据库 | 托管 PostgreSQL 或云主机自装；开自动备份（多数免费档没有，这项可能就是付费的理由） | ⬜ |
| 发信正式化 | Resend + 验证自有域名（`RESEND_API_KEY` + `MAGIC_LINK_FROM=Loom <login@域名>`）；**必须验证域名**，否则默认发件人朋友收不到 | ⬜ |
| 运维底线 | Sentry/日志留存、备份恢复演练、404/500 页——见上线前准备方案 §四 | ⬜ |
| 合规 | 面向国内公网：ICP 备案最先启动（流程 1~3 周）、隐私政策、分享内容下线能力——见 §五 | ⬜ |
| 限流 | 单实例阶段维持进程内存版够用；**上到多实例时**才需要换共享后端（Redis）——别提前 | ⬜ |

关键实施顺序：**发信正式化 → 承载与域名 → 运维底线 → 合规**。发信最先是因为
SaaS 用户从注册（魔法链接）那一刻就要收到邮件，其余可以边跑边补。

### 3.3 演示库与正式库分开

`pnpm demo` 的演示（观众随手注册）**不要连正式 SaaS 的库**：演示时给脚本指一个独立的
`DATABASE_URL`（或演示后清库）。理由：演示环境跑的是日志转发模式（拿到日志的人都能登录）
且限流是宽松的单机版，与正式服务的安全假设不同，混库会把演示风险带进正式数据。

---

## 四、两种模式的环境变量对照（部署时照抄）

| 变量 | 自托管（模式 A） | 正式 SaaS（模式 B） |
| --- | --- | --- |
| `DATABASE_URL` | 本机 PostgreSQL | 托管 PostgreSQL |
| `BETTER_AUTH_URL` | `http://localhost:3000`（demo 时跟隧道 URL 走） | `https://正式域名` |
| `BETTER_AUTH_SECRET` | 本地生成一次并持久化（每次随机 = 全员掉线） | 部署平台环境变量面板，生成后不动 |
| `RESEND_API_KEY` / `MAGIC_LINK_FROM` | 可不配（日志模式） | **必配** + 已验证域名 |
| LLM key（`OPENAI_API_KEY` 等 / `CUSTOM_OPENAI_*`） | 自选 | 必配至少一家（或让用户自带 key 时走 `CUSTOM_OPENAI_*`） |
| `MAGIC_LINK_LOG` | 仅临时演示设 `=1` | **严禁设置** |

代码内对环境的唯一分支是 `sendMagicLink`（`src/lib/auth.ts`）：
配了 Resend 走邮件；没配则开发环境/显式演示模式落日志，生产直接拒启动。
除此之外无任何"部署形态"分支——两种模式跑的是同一个构建产物。

---

## 五、任务清单

**SaaS 主路（按序）**：

- [ ] Resend 域名验证 + 发信正式化（3.2 第一项，最先做）
- [ ] 选定云托管平台，部署单实例 + 域名 + HTTPS，`BETTER_AUTH_URL` 指正式域名
- [ ] 托管 PostgreSQL + 自动备份
- [ ] Sentry / 日志留存 + 最小告警（上线前准备方案 §4.1）
- [ ] 备份恢复演练一次（§4.2，没演练过的备份等于没有）
- [ ] 404/500/meta/robots（§4.3）
- [ ] 合规：ICP 备案（面向国内则最先启动）、隐私政策与用户协议（§五）
- [ ] 上线演练清单全绿后灰度开放（§六）

**自托管分发（远期，按需求触发）**：

- [ ] Docker Compose（app + postgres + migrate deploy 进 entrypoint）
- [ ] `docker compose up -d` 一段入门 README

**明确不做**：多平台 OAuth（留 provider 位）、支付计费、WAF、为自托管做图形化安装器。
