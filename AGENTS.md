# AGENTS.md

> 给 AI 的项目速查。目标是**读完这一页就能动手**，不用再翻源码查结构。
> 内容过期时请顺手更新这一页。
>
> **这一页只放结论、硬规矩与索引**：方案理由、实施过程、排查细节一律放 `docs/`
> （分工与写法见 §11）。
>
> 语言：代码注释与文档一律**简体中文**；提交信息中文。
> 包管理器：**pnpm**（不要用 npm / yarn，仓库锁的是 pnpm-lock.yaml）。

---

## 1. 三十秒版本

Loom 要做的是**本地自托管的个人/团队智库**（Next.js 15）——
解决 AI 工具使用的**碎片化**：聊散的结论不沉淀、上下文锁在各个工具里不互通。
知识在这个系统里**编译一次、越用越值钱**，分三步：

- **产生**：对话是上下文的出生方式。AI 的回复不是"一段文字"，而是
  **一串类型化块**——流式解析、逐块渲染，能看、能点、能改、能回问。
- **沉淀**：好内容定稿成**文档**（上下文的单位是文档，不是对话记录），
  文档里继续富渲染、可写、可检索，文档之间建立**看得见的关联**
  （相关文档/主题页），不靠人在页面之间切换。
- **复用**：文档反哺 AI——高频知识前置编译成主题页（LLM Wiki），
  长尾知识即时检索（RAG）——**RAG 管长尾、Wiki 管高频**；
  搜索、共享、权限都以文档为边界。

目标工作流：早上聊一句"今天要做什么"，AI 整理出今天需要的上下文文档，
拿到别处去用；团队重合的工作以共享文档复用上下文，不想共享的用权限隔离。

**三条理念（判断一个新功能该不该做：先过理念，再看阶段，不跳步）**：
① 面向人的展示优先于面向机器的组织；② 上下文的联系可以加强人的联系；
③ 上下文的关联胜过上下文的切换。权威出处：`docs/00-总览与理念/智库理念与LLM-Wiki融合.md`
（含 LLM Wiki 与 RAG 的互补架构、已拍板决策、落地路径 §七）。

六阶段路线：一、富渲染对话 ✅ → 二、文档载体 ✅ → 三、自托管底座 🔶（登录/隔离/演示已落地）→
四、上下文语义 ✅（P0–P2 + 智库 P0–P3）→ 五、团队协作 🔶（P0 共享 ACL + P1 评论/活动流）→
六、Agent 编排 🔶（A0–A4 已实施 2026-12-03：任务模型 + worker + 收件箱整理 + 任务台 + 文档体检与编辑提案签收 + 每日简报与调度 + 主题页编译；方案见 `docs/05-对话与Agent/Agent编排方案.md`）。

最重要的四条规矩（违反了会出真故障）：

1. 扩展文件**只能** `import { … } from "@/lib/extensions"`。写 `@/lib/extensions/loader` 会成环，
   表现为 `Cannot read properties of undefined (reading 'registerXxx')`。
2. **改颜色只改 `src/lib/theme/tokens.ts`**。其它任何文件（含 `globals.css`）都不写颜色字面量。
3. 改完跑 `npx tsc --noEmit` + 相关 `verify/*.test.ts(x)`。构建通过不等于运行时对——涉及扩展加载的改动要
   真正起一次服务验证（那条循环依赖故障就是在打包后才暴露的）。
4. 服务端的 QueryClient **必须每次请求新建**（`makeQueryClient()`）。Node 里模块级单例会被所有
   请求共享，用户 A 的对话数据会被用户 B 读到（见 §5.5）。

---

## 2. 技术栈

| 层 | 选型 | 备注 |
| --- | --- | --- |
| 框架 | Next.js 15（App Router + Turbopack dev） | React 19 |
| 语言 | TypeScript 6.0，`strict: true`（TS6 起默认） | 路径别名 `@/* → src/*`、`~/* → 项目根`；`noUncheckedSideEffectImports` 默认开，普通 `*.css` 的声明在 `src/global.d.ts`（Next 只声明了 `*.module.css`） |
| 样式 | Tailwind 3.4 + CSS 变量 + `tailwindcss-animate` | shadcn 风格（`components.json`）；交互原语 = Radix（对话框/菜单/浮层/select）+ sonner 轻提示 + **cmdk 命令面板（⌘K）**，统一包装在 `components/ui/*`，样式只吃 tokens（方案 `docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md`） |
| 图标 | lucide-react | |
| 校验 | Zod 4（4.6） | **块的 schema 是单一事实来源**：校验 + 编辑表单 + 提示词示例都从它派生。JSON Schema 出口用原生 `z.toJSONSchema()`（128 行手写包装器已随 2026-11-08 升级删除，见 `docs/06-工程与基础设施/上线前准备方案.md` §7.1）。**写 schema 必须用 zod 4 语法**：`z.record` 双参必填、表单派生走 `def.type` / `def.entries` / `z.toJSONSchema` 等公共 API，禁止 `_def.typeName` 这类 zod 3 私有内部 |
| LLM | 自研 Provider 层：OpenAI-compatible REST 适配，覆盖任意网关 | Vercel AI SDK 3 与 `@ai-sdk/*` 是脚手架遗留的 0-import 死依赖，已于 2026-11-08 移除（同 §7.1），不要在代码里重新引入 |
| Embedding | **Ollama 自托管**（OpenAI-兼容 `/v1/embeddings` 端点，自写 fetch，**不引 SDK**） | 本地配 `nomic-embed-text` / `bge-m3`；配置 `CUSTOM_OPENAI_EMBEDDING_URL/MODEL/DIM`（云端 OpenAI 兼容网关同样可用）。**DIM 必须部署期定死**（换模型 = 全量重算，有幂等回填脚本）；向量主路 pgvector HNSW、降级进程内余弦。见 `docs/03-文档系统与协作/上下文系统实现记录.md` §3 |
| 数据 | Prisma 5 + PostgreSQL 18 + pgvector（Docker 容器 `loom-db`，`docker-compose.yml`） | 26 张表（含 `User` / `Session` / `Account` / `Verification` 登录态、`Document` 系、共享/评论/活动流、`DocumentChunk` / `DocumentLink` 派生表、`AgentTask` / `AgentProposal`）。`DATABASE_URL` 在 `.env`（见 §8.5），指向 `localhost:5433`（避开 Windows 服务版 PG 的 5432）；缺省兜底 `localhost:5432/loom`（不含密码） |
| 运行时 | Node ≥ 20 | 扩展注册在 `instrumentation.ts` 启动时预加载 |
| 客户端缓存 | TanStack Query 5.105 + `idb-keyval` | 对话取数 / 缓存 / IndexedDB 持久化。**所有 `@tanstack/*` 必须同版本**（peer 会卡），见 §5.5 |
| 客户端全局状态 | **zustand 5.1**（2026-11-18 引入，服务块个性化定制/偏好层） | **三条规矩**（`docs/01-渲染与块管线/块个性化定制方案.md` §12.4）：① 服务端数据不进 zustand——偏好表是 source of truth，读取走 Query，zustand 只放渲染合并需要的已解析快照；② SSR hydration：`persist` 配 `skipHydration`，首帧防闪烁沿用明暗模式的 next-themes 内联脚本先例；③ 旧手写单例不强制迁移，渐进替换。selector 订阅是"几十个块各订各的偏好"场景的正解 |
| 服务端日志 | pino 10（+ `pino-pretty` 仅开发） | 只在 `observability-pino.ts` 里 import，客户端 bundle 里没有它。细节见 §5.9 |
| 回归测试 | Vitest 5 | `verify/**/*.test.ts(x)`（1787 条断言；`pnpm verify` 默认 1574 条、不含 3D 的 213 条，`pnpm verify:all` 全量，本机全量约 4 分钟）。断言入口是 `verify/_harness.ts` 的 `check()`，**一条 `check` = 一条 test**；不参与 Next 构建，配置在 `vitest.config.ts`（全量）与 `vitest.fast.config.ts`（默认）。`.tsx` 是组件级回归，跑在 **jsdom** 里（唯一为此新增的 devDependency，见 §3） |

**没有**的东西：没有组件库依赖（shadcn 风格手写）、没有 CI 与 git hooks（所以 `pnpm verify` 要自己记得跑）。
全局状态分层：服务端数据走 Query，客户端全局状态用 zustand（规矩见上表），局部 UI 状态照旧 useState。

> 2026-10-30 已从 SQLite 迁到本机 PostgreSQL（记录见 `docs/05-对话与Agent/对话缓存方案.md` §12）。
> 原 `data/app.db` 已停用，保留作备份。业务代码一行没改。

---

## 3. 常用命令

```bash
pnpm install                 # 安装

# ---- 数据库（本机 PostgreSQL 18）----
pnpm db:status               # 连通性 + 各表行数；排查问题先跑它
pnpm db:studio               # Prisma Studio：浏览器里看/改数据
pnpm db:psql                 # 进 psql（提示输密码）
pnpm db:generate             # 生成 Prisma Client（改 schema 后必做，首次克隆也要）
pnpm ctx:check               # 上下文子系统体检：语义模型来源 + embedding 端点连通/模型/维度，
                             # 失败输出直接给修复命令（含 Ollama 进程早于 OLLAMA_MODELS 的坑）
pnpm db:migrate              # 建迁移并应用（改 schema 走这个）
pnpm db:push                 # 直接同步表结构，不留迁移历史（开发期图快）
pnpm db:reset                # 清空重建（有确认提示，别一路回车）
pnpm db:up                   # 启动 Postgres 服务（需管理员终端）
pnpm db:down                 # 停止 Postgres 服务

# ---- 环境变量 ----
# .env        必需：DATABASE_URL。放错文件会踩坑，见 §8.5
# .env.local  可选：LLM 的 API Key；不填进演示模式
cp .env.local.example .env.local   # 可选：填 Key
# 用自定义 OpenAI-兼容网关（CUSTOM_OPENAI_*）时，模型能不能调工具要**自己声明**：
# 默认关（模型手写围栏）；确认网关认 tools 字段再开 CUSTOM_OPENAI_SUPPORTS_TOOLS=1

pnpm dev                     # 开发（Turbopack），http://localhost:3000
pnpm build                   # 生产构建
pnpm start                   # 起生产服务
pnpm typecheck               # tsc --noEmit（等价于 npx tsc --noEmit）
pnpm lint                    # next lint
pnpm verify                  # 跑全部回归（Vitest，约 16s，1644 条断言）
pnpm verify -- blocks        # 只跑名字里含 blocks 的文件
pnpm verify:watch            # watch 模式

# ---- Agent worker（阶段六，docs/05-对话与Agent/Agent编排方案.md）----
pnpm agent:worker            # worker 独立进程（生产形态；dev 默认内嵌，LOOM_AGENT_INLINE=0 关）
pnpm agent:smoke [--wait]    # 冒烟：建一条 custom 任务，--wait 等终态（需 worker 在跑）
pnpm agent:a1                # A1 端到端验收：种子 10 草稿 → 整理 → 签收 → 验证 → 清理（自带执行，不依赖 worker）
pnpm agent:a2                # A2 端到端验收：种子 3 篇问题文档 → 体检 → 签收 → stale → 清理（自带执行）
pnpm agent:a3                # A3 端到端验收：调度开关 → 定时建简报 → 空库不编造 → 转正 → 活动流（自带执行）
pnpm agent:a4                # A4 端到端验收：3 篇同标签 → 主题页提案（synthesis+来源）→ 转正 → 部分完成软着陆
# 定时调度默认关：LOOM_AGENT_AUTO=1 才启用；LOOM_BRIEF_AT（默认 08:00）/
# LOOM_LINT_AT（默认 09:00，周一）调时刻

# ---- MCP 只读出口（docs/05-对话与Agent/MCP服务端方案.md）----
pnpm mcp:server            # MCP stdio 服务（通常由客户端拉起；LOOM_MCP_USER=邮箱 绑身份，缺失拒绝启动）
pnpm mcp:smoke             # 端到端冒烟：握手 → 三件套 → 拒绝路径 → stdout 纯净（需 loom-db，不需 Web）

# ---- 外部内容投递（docs/05-对话与Agent/外部内容投递入口方案.md）----
pnpm ext:build             # 编译浏览器扩展到 extension/dist（Chrome「加载已解压」）
pnpm ext:typecheck         # 扩展独立类型检查（不混进 Next 的 tsc）
pnpm inbox:mail            # 邮件 IMAP 轮询 worker（LOOM_INBOX_* 见 .env.local.example）
```

数据库是**Docker 容器**（`loom-db`，`docker compose up -d` 启动，`restart: unless-stopped` 开机自启，
镜像 `pgvector/pgvector:pg18` **预装 pgvector**），**不随 `pnpm dev` 启停**。
Prisma 是懒连接——`pnpm dev` 起成功不代表库通了，打开 `/docs`（会查库）才算真验证过。
连不上先跑 `pnpm db:status`，它会直接告诉你该执行哪条命令。

回归脚本在 `verify/` 下，是 **Vitest 测试**（`*.test.ts(x)`，跑法见 §3；断言入口是
`verify/_harness.ts` 的 `check()`，**一条 `check` = 一条 test**）。大多只依赖 `src/lib/**`；
组件级回归跑在 jsdom：`verify/*.ui.test.tsx`、`doc-editor-source.test.tsx`、`code-block.test.ts`。

- `code-block.test.ts`：渲染 `CodeBlock` 本身；
- `whiteboard-overlay.ui.test.tsx`、`doc-images.ui.test.tsx`、`blocknote-editor.ui.test.tsx`、
  `wiki-graph-pointer.ui.test.tsx`、`world-session.ui.test.tsx`、`doc-editor-source.test.tsx`：
  **组件级回归**。所有组件级文件的第一行必须是 `// @vitest-environment jsdom`
  （其余文件仍是 node 环境）。约定：
  - 只多一个 devDependency **`jsdom`**，**不引 testing-library**——渲染用
    `react-dom/client`、交互用原生 `dispatchEvent`、断言用 DOM 查询；
  - R3F 必须 `vi.mock("@react-three/fiber")` 换成占位 div（jsdom 没有 WebGL），
    用 `[data-testid="viewport"]` 判别"这块在渲染 3D"；
  - jsdom 缺的浏览器 API 只补两个：`Element.prototype.scrollIntoView`、
    `IntersectionObserver`；
  - 这一层专门锁**纯函数照不到的东西**：注册/卸载时序、`useSyncExternalStore`
    的快照引用、同名块接管、卸载后的 UI 状态。为什么必须有这一层：
    `docs/02-3D与世界块/世界块能力方案.md` §14.2（前 9 个线上故障里 4 个只有它能抓到）。

`vitest.config.ts` 的 `include` 是 `verify/**/*.test.ts(x)`，跑全量；
`vitest.fast.config.ts` 在此基础上排除 3D / 世界块 / 画布共 5 个文件——
`pnpm verify` 走它（日常门禁），`pnpm verify:all` 跑全量，`pnpm verify:3d` 只跑那 5 个。
改 `scene3d` / `LiveRoom` / `Canvas` 前必须跑 `pnpm verify:3d`。
非测试脚本统一放 `scripts/`，不要放回 `verify/`。

**改环境变量一律走 `withEnv()`**（同一个文件里）。手写清理有两个坑，都出过：
清理写在最后一行时中途抛错就漏；写回 `process.env.X = before` 而 `before` 是
`undefined` 时，Node 会强转成**字符串 `"undefined"`**（真值），"没配"变成"配了垃圾值"。
`withEnv` 用 `try/finally` + `undefined → delete`，同步异步都恢复。

| 脚本 | 验证什么 |
| --- | --- |
| `landing.test.ts` | 首页（P5 重写）：织锦演示图自洽（id 唯一 / 边端点存在 / 无孤点）、文案非空、链接站内、**数量没被写死**、旧演示组件不得复活、演示剧本无 artifact 围栏 |
| `command-palette.test.ts` | ⌘K 接线（P7）：cmdk 在依赖里、AppShell 挂面板并绑 ⌘K/Ctrl+K、两个 Rail 实例都有入口、面板取 `/api/documents` 且导航清单与左轨同源 |
| `mcp-server.test.ts` | MCP 只读出口：三件套 schema 默认值/上限、只读不变量（零写库调用）、可见性与草稿闸静态扫描、stdout 纯净（无 console.log）、脚本 fail fast 接线；真实库行为归 `pnpm mcp:smoke` |
| `wiki-clip.test.ts` | 网页剪藏 P0：URL 规范化与幂等键、SSRF 私网判定、readability 提取与 gfm 表格/围栏转换、Inbox 草稿闸与 import 管线复用静态扫描、路由/入口/徽标接线、provenance 数据模型 |
| `external-inbox.test.ts` | 外部投递 D0/D2：幂等键与剪藏同键、标签/标题归一、内核只建 Inbox 且无旁路写、两端点 Bearer+写限流+413 映射、`external.ingest` 审计、MCP 写工具改调内核、设置页投递说明接线 |
| `extension.test.ts` | 浏览器扩展 D1：MV3 清单与权限最小（无 `<all_urls>`、域名运行时申请）、两个右键动作与端点映射、Bearer 与只投递不读取、构建接线 |
| `inbox-mail.test.ts` | 邮件入库 D3：自动回复过滤、Message-ID 幂等、text/HTML 正文选择、远程图片占位、截断、worker 标记已读/限次/凭据不落日志、依赖与入口接线 |
| `blocks-parser-incremental.test.ts` | 流式增量解析：块 id 跨帧稳定、定型块复用同一对象引用 |
| `block-cache.test.ts` | 块解析缓存：按消息分桶、淘汰最旧而非全清（机制见 `docs/01-渲染与块管线/块解析缓存.md`） |
| `block-patch.test.ts` | 就地编辑回写：只换改动的那一段、未知字段保留、块 id 稳定 |
| `retire-artifacts.test.ts` | 退役迁移：旧工件快照 → 文档围栏（块回 ```kind JSON、markdown 回原文） |
| `table-form-blocks.test.ts` | 表格块 / 表单块：解析、编辑、存为文档 |
| `tool-blocks.test.ts` | 工具产块：注册、参数 → JSON Schema、服务端围栏一定能解析、自定义网关的工具开关与回落记忆 |
| `prompt-engineering.test.ts` | 每个块的 example 必须通过自己的 schema；清单按需注入 |
| `packs.test.ts` | 扩展包：能力降级、显式禁用、barrel 无循环依赖 |
| `observability.test.ts` | 事件真的会打出来（级别映射 / schema / turn 上下文 / pino 那条路） |
| `theme-tokens.test.ts` | 两套模式的 `--chart-*` 都有值且真的翻转、渲染器无硬编码色值、织机三色与动效齐备、**字号阶梯与圆角守卫（禁用 `text-[Npx]` / `rounded-[…]`）** |
| `mascot.test.ts` | 鲁姆：七态转移表与回落时长、六张透明素材规格、色板出处锁 tokens.ts、块感知脉冲映射、丝线换装 filter 派生 |
| `documents.test.ts` | 定稿：标题推断、带不带提问、**提问里的围栏被转义**、块序列不丢、坏围栏原样保留、Inbox 去重、摘要/块数；**用户贴图/纯图消息进文档、派生路径剥离 base64、路由 attachments 接线** |
| `document-edits.test.ts` | 写路径：删/移/插入、边界不吞块、未知字段与坏围栏不丢、插入骨架必须解析成真块、菜单不含页面积木 |
| `folders.test.ts` | 目录树：排序与层深、父缺失/成环不丢节点、子孙集合、三种移动拒绝、面包屑、order |
| `diff-search.test.ts` | 版本 diff（增/删/改/移动/超大降级）与切词（中文词 + bigram 兜底、标题加权、标签进索引） |
| `code-block.test.ts` | 代码围栏渲染成 CodeBlock（不是裸 `pre`）、复制/下载拿到的是原文 |
| `scene3d-blocks.test.ts` | 3D 场景块：schema 校验、地图编码、门/出生点纯函数、碰撞与脱困（软碰撞、窄缝、`findFreeSpot` 不把人弹到墙外） |
| `world-session.test.ts` | 世界会话：position/背包/持久化/LRU、注册表（owner 幂等、后注册者接管、卸载校验 owner）、**写入后快照必须换新引用** |
| `world-session.ui.test.tsx` | **组件级（jsdom）**：两块互通、点「前往」换房且视口跟随、StrictMode 双挂载、同名接管、卸载后卡片门状态刷新 |
| `whiteboard.test.ts` | 画板：whiteboard 围栏解析 / emit_whiteboard 工具 / 图片清洗与视觉闸门与近期窗口 / attachments 容错 / 场景解析与浮层草稿 |
| `whiteboard-overlay.ui.test.tsx` | **组件级（jsdom）**：输入栏一体化 composer 结构、画笔按钮、portal 浮层开关、草稿恢复与清空、「发给 AI」只进待发送区不自动发送 |
| `doc-images.ui.test.tsx` | **组件级（jsdom）**：文档内联附图的 data URL 放行、多图缩略、点开灯箱与 Esc/遮罩关闭、外链图不被缩略 |

**不是测试、不会被 `pnpm verify` 收进去**：这些脚本已统一迁到 `scripts/`
（`emit-stats.ts` 读日志汇总成功率、`conversation-save-race.ts` 要真实 PostgreSQL、
`wiki-lint.ts` 体检、`wiki-links-backfill.ts` 一次性回填），各有 `pnpm` 别名，
见 `package.json` 的 `log:emit-stats` / `db:race-check` / `wiki:lint` / `wiki:links-backfill`。

起服务验证扩展加载改动（关键，别省）：

```bash
pnpm build
node node_modules/next/dist/bin/next start -p 3111
curl -s http://127.0.0.1:3111/api/extensions      # 应 200，且 stderr 无 instrumentation 报错
```

---

## 4. 目录约定

```
src/
├── app/
│   ├── page.tsx                 首页（P5：交互织机 LoomHero + 知识织锦 KnowledgeWeave；文案只在 content/landing.ts）
│   ├── c/[conversationId]/      对话主页（/c/new 新建）——产品主入口
│   ├── docs/                    文档 = 会话定稿出来的稿子（目录树 + 标签筛选 + 分页 + 可写阅读页；graph 图谱 / seed 演示种子）
│   ├── tasks/                   任务台（阶段六 A1）：待签收提案 + 任务进度 + 模板卡，RSC 直读库
│   ├── p/[shareId]/             公开分享（服务端组件，读快照；历史工件快照仍兼容渲染）
│   ├── login/                   邮箱魔法链接登录（better-auth；开发期未配发信时链接在服务端日志）
│   ├── settings/                设置总页（账号/外观/块偏好/扩展四 section，外观与块偏好占位）
│   │   └── extensions/         扩展管理
│   └── api/                     chat / models / conversations(+messages) / documents(+revisions/publish/export) / folders / shares / extensions / auth / agent(tasks+proposals)
├── content/
│   └── landing.ts                  首页全部文案（改首页文字只改这里）
├── components/
│   ├── layout/                  ★ 织机壳：AppShell（h-dvh 机架 + <lg 左轨抽屉）/ Rail（左轨导航）/ RailMenuButton / CommandPalette（⌘K 命令面板）
│   ├── brand/                   LogoMark / ShuttleMark（梭标）/ ThreadDivider（织线分隔）/ WarpBackdrop
│   ├── ui/                      ★ 交互原语包装（Radix 对话框/菜单/浮层/select + cmdk + sonner），样式只吃 tokens
│   ├── landing/                 LoomHero（交互织机 Canvas）/ KnowledgeWeave（知识织锦 Canvas，数据在 content/landing.ts）
│   ├── chat/                                          ChatPanel / MessageList / ChatBlock（就地编辑入口）/ BlockActions（存为文档）
│   ├── render/                  BlockScheduler + 各类块渲染器 + CodeBlock（语言标签 / 复制 / 下载）+ BlockEditPanel（Zod 表单，对话与文档共用）
│   ├── blocks/                  历史工件快照的白名单区块（hero / features / faq / cta / stats / gallery / testimonial / footer / text；分享页兼容渲染用）
│   ├── workspace/               FieldControl（块编辑表单的枚举控件，历史目录名保留）
│   ├── docs/                    DocEditor（写视图：插入块 / 源码模式 / 自动保存 / 删块撤销）/ DocBlock / useDocumentEditor（防抖 + 冲突 + reset）/ DocHistory（版本抽屉 + diff）/ DocShare（发布 + 复制链接）/ DocProposalStrip（本页待签收提案条）/ FolderTree / TagEditor / DocRowActions（置顶 + 移动）/ DocList / DocTitle / DocActions
│   ├── tasks/                   TaskComposer（模板卡 + 自定义目标）/ SuggestionBar（建议条·现算）/ ProposalReview（逐条预览 + 低风险批量）/ TaskAutoRefresh（5s）/ TaskCancelButton
│   ├── mascot/                  MascotDock（右下角鲁姆：状态换图 / 拖拽 / 专注 / 隐藏）
│   ├── wiki/                    WikiGraph（知识图谱 2D/3D 画布 + 悬停邻接）
│   ├── settings/                MascotPanel 等设置面板
│   └── providers/               QueryProvider（Query + devtools + IndexedDB 持久化）
├── lib/
│   ├── query-client.ts          ★ QueryClient 工厂（**服务端 per-request**）+ 持久化常量
│   ├── queries/                 conversation.ts（客户端 fetch）/ .server.ts（服务端直查库）
│   ├── extensions/              ★ 扩展机制核心：registry / loader / builtins / types
│   ├── llm/                     Provider 接口 + SSE 解析 + 各家适配 + 工厂
│   ├── chat/                    blocks-schema（块协议）/ blocks-parser（增量解析）/ system-prompt（八节，按需拼装）/ block-catalog（页面积木 + 组件两级清单）/ block-examples（示例生成 + 意图规则 + BM25 词法检索） / builtin-tools（emit_*）/ tool-gate（网关不认 tools 的进程内记忆）
│   ├── agent/                   ★ Agent 任务（阶段六 A0–A4）：types(预算/租约/工具子集) / queue / runner / prompts / tools / clusters(主题页标签聚类·纯函数) / model / worker / scheduler(定时·默认关) / proposals(负载 schema + 建提案) / review(签收：抢占→落库→stale)——任务工具不入全局注册表，见 docs/05-对话与Agent/Agent编排方案.md §十三
│   ├── mcp/                     ★ MCP 只读工具层（三件套 handler，全复用现有 lib；传输壳在 scripts/mcp-server.ts，见 docs/05-对话与Agent/MCP服务端方案.md）
│   ├── observability.ts         ★ 结构化事件日志门面层（logEvent / logEventOnce / installSink），排查静默失效的唯一抓手
│   ├── observability-node.ts    服务端：把 AsyncLocalStorage 注册进门面层（turn 上下文）
│   ├── observability-pino.ts    服务端输出层：pino + redact + 落盘（只在 instrumentation 里 import）
│   ├── artifacts/serialize.ts   仅退役迁移用（旧工件快照 → 文档围栏），工件线已退役见 docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md
│   ├── documents/               types / compose（消息→文档：标题、带不带提问、Inbox 去重）/ serialize（删·移·插入·骨架）/ folders（树·层深·能否移动）/ search（ts_rank 原生 SQL）/ revisions（快照与保留策略）/ diff（行级 LCS）
│   ├── search/tokenize.ts       ★ 全项目唯一分词：中文词 + bigram 双份（词典外的词靠 bigram 召回）
│   ├── schema/inspector-fields  Zod → 编辑表单字段（同时服务对话就地编辑与提示词目录）
│   ├── theme/tokens.ts          ★ 全项目颜色唯一来源
│   ├── mascot/                  ★ 鲁姆状态机协议（sprite 素材映射 + 丝线换装 filter / machine 纯函数转移表 + 块感知脉冲映射 / store(zustand,skipHydration，pulse 瞬时态) / bind 聊天事件）；素材在 public/mascot/，方案见 docs/02-3D与世界块/虚拟形象方案.md
│   ├── hooks/                   use-chat-stream（SSE 消费）/ use-conversation-sync（消息幂等同步）
│   └── db.ts / db-mappers.ts    Prisma 单例 / 行↔应用层映射
├── extensions/                  ★ 用户扩展点（唯一该放扩展的地方）
│   ├── blocks/ providers/ themes/ tools/ packs/
│   └── index.ts                 新增扩展文件后在这里加一行 import
└── instrumentation.ts           启动时预加载注册表
```

**放东西的地方**：新增块 → `src/extensions/blocks/`；新增 LLM 供应商 → `src/extensions/providers/`；
新增 AI 可调用工具 → `src/extensions/tools/`；一组同进同退的扩展 → `src/extensions/packs/`。

---

## 5. 核心概念速查

### 5.1 块协议

AI 在回复里写**围栏**，客户端增量解析成块：

````
```chart
{ "type": "bar", "data": [...] }
```
````

10 种 kind（`src/lib/chat/builtin-blocks.ts`）：`markdown` / `chart` / `canvas` /
`table`（可排序、点行追问）/ `form`（输入回传）/ `component` /
`scene3d`（声明式 3D 场景，含体素扩展）/ `source`（引用来源）/ `whiteboard`
（自由绘图白板：AI 递块与输入栏按钮打开的浮层共用 `WhiteboardCanvas` 内核，
方案见 `docs/02-3D与世界块/画板方案.md`）/ `degraded`（解析失败的内部降级卡，模型不产出）。
`artifact`（整页提案）已于 2026-12-03 随工件线退役（`docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md` §2）。

要点：

- **一个 Zod schema 三用**：校验渲染、派生编辑表单（`inspector-fields`）、生成提示词示例
  （`BlockSpec.example`）。所以**新增块必须给 `example`**（`verify/prompt-engineering.ts` 会查）。
- **块 id 必须在流式过程中保持稳定**，定型块复用同一对象引用 —— 渲染层 `React.memo` 的前提。
- 解析失败**不抛错**，退化成源码文本：模型写坏 JSON 的表现是用户看到一坨 JSON，不是报错。

### 5.2 扩展注册表

`src/lib/extensions/registry.ts` 是全局 Map 集合；注册顺序编排在 `loader.ts` 的 import 列表里
（`reset → builtins → @/extensions`，后写者胜，**用户扩展可覆盖内置**）。
注册函数：`registerBlock` / `registerProvider` / `registerTheme` / `registerTool` / `registerPack`。

扩展包（`registerPack`）= 一组扩展 + 能力声明（`network` / `storage` / `tools` / `vision`）。
**门禁在加载期**：缺能力则 `register()` 根本不被调用。三种不激活都留原因（缺能力 /
`LOOM_DISABLE_PACKS` / register 抛错），`GET /api/extensions` 一次答清。
`vision` 默认**不给**——它取决于当前模型，加载期判断不了。

### 5.3 数据怎么流

```
输入 → POST /api/chat → Provider.streamChat（NDJSON 流）
     → 工具循环（模型调 emit_* → 服务端执行 → 块以围栏文本写回同一条流）
     → 客户端 use-chat-stream 逐帧消费
     → blocks-parser 增量解析 → BlockScheduler 分发 → 各块渲染器
     → use-conversation-sync 按 id 幂等回写（POST /api/conversations/[id]/messages）
```

块从对话到文档的沉淀通路：回答上的「存为文档」/ 块级同款按钮（`BlockActions`）→
`compose.ts` 拼装 → `POST /api/documents` → 跳 `/docs/<id>`。
（「转工件」通路已随工件线退役，2026-12-03。）

历史消息的加载**不在这条链上**：`page.tsx` 服务端预取 → `dehydrate` → `HydrationBoundary`
→ 客户端 `useQuery` 命中 → `ChatPanel` 内层才挂载（详见 §5.5）。

### 5.4 工件（已退役，仅分享页兼容）

工件整页线于 2026-12-03 退役（`docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md` §2）：`/workspace/[id]`、
`/projects`、「转工件」入口均已删除，`artifact` 块不再注册。存量数据由
`scripts/retire-artifacts.ts` 一键转成文档；`/p/<shareId>` 仍能渲染**历史工件快照**
（`components/workspace` + `components/blocks` 白名单因此保留）。
新内容一律走文档——**不要再往工作台加任何编辑或生成能力**。

### 5.4b 文档（P0 定稿 + 阅读，P1 可写）

**文档 = 会话里的一条回答定稿出来的稿子。** 与工件是两个东西：

| | 工件（已退役） | 文档 |
| --- | --- | --- |
| 内容 | `blocks`（拍平的 JSON 块，无原文） | `content`（markdown 原文，块是派生索引） |
| 用途 | 页面（主题 / 发布 / 逐块精修） | 稿子（可搜索 / 可导出 / 可继续写） |

硬规矩：

1. **定稿即断开**。`sourceConversationId` / `sourceMessageIds` 都不是外键，写进去的是 content 副本——
   源消息之后被编辑、重新生成、删除，文档都不变。
2. **原文原样搬，不清洗**。坏围栏进文档后仍退化成源码文本（与 `blocks-parser` 的降级一致）。
3. **带提问要转义围栏**。用户提问里的 ```chart 若原样引用，会被渲染成真的块——
   `compose.ts` 的 `escapeFences()` 把行首围栏转义成 `\`\`\``，正则不再误判。
4. **草稿（inbox）每会话最多一份**：重复「存为文档」按 messageId 去重后追加，
   点「移出草稿」才进 `/docs` 主列表。

写路径（P1）三条，按"改的是什么"选：

| 改什么 | 走哪 | 为什么 |
| --- | --- | --- |
| 块内文字 / 属性 | `patchBlockContent`（`lib/chat/block-patch.ts`） | 只换那一段原文，排版与未知字段都不动 |
| 增 / 删 / 移块 | `lib/documents/serialize.ts` | `scanBlockSpans` 的 raw 就是 md，按新顺序拼切片即无损；**代价是块间空行被规整** |
| 整篇手写 | 直接改 `content`（源码模式） | 坏围栏的出口，能看见也能修 |

5. **`PATCH /api/documents/[id]` 带 `baseUpdatedAt`**：不一致回 409 + 当前文档，
   UI 给"以服务端为准 / 用我的覆盖"。**客户端每次保存成功后必须更新 base**，
   否则第二次保存必然 409（`useDocumentEditor` 里已经处理）。
6. **插入菜单只认围栏 kind**（markdown / chart / canvas / table / form / component）。
   `listBlocks()` 里的 hero / features 是**页面积木**（artifact 内部区块），
   插进正文只会变成裸露 JSON。新块骨架取 spec 的 `example`（已被回归守着能过 schema）。
7. **文档页要包 `BlockContextProvider`**（`canPatch: true, canAsk: false`）：
   这样图表 / 表格能给编辑入口，但点击追问仍然降级——文档里没有对话可追问。
   分享页 / 预览不包，用的是 `INERT` 默认值。

通路：回答上的「存为文档」→ `POST /api/documents`（查消息 → `compose.ts` 拼装 → 落库）→ 跳 `/docs/<id>`；
文档页的改动 → `useDocumentEditor`（400ms 防抖）→ `PATCH` 整份 content → 服务端重算 blocks。

**用户消息里的图片**（2026-11-28 用户反馈）：图存在 `Message.attachments`，与 content 分离。
定稿时 `lib/documents/images.ts` 把它写成 `![用户附图 N](data:…)` 一并进提问引用块，
纯图消息不再被 `filter(content.trim())` 丢掉；content 仍是唯一事实源，分享快照 / 版本 /
导出自动带上图。base64 只留在 content：`stripInlineImages` 在检索列、AI 摘要、切片嵌入、
blocks 缓存之前先剥掉；渲染层 `InlineImage` 给小缩略 + 点击灯箱。

### 5.4c 文档的整理 / 检索 / 版本 / 交付（P2）

| 能力 | 落地方式 | 硬规矩 |
| --- | --- | --- |
| 目录 | `Folder` 扁平行 + `lib/documents/folders.ts` | 最多 3 层；删目录**级联删子目录、文档回根**（文档永不删）；移动必须过 `canMoveFolder`（防环 / 防超深），UI 拦不住直接发请求 |
| 标签 | `tags` JSON 字符串，写前统一小写 + 去重 | 筛选必须 `tags contains "\"tag\""`（带引号），否则 `a` 会命中 `ab` |
| 置顶 | `pinned` + `PATCH` | 列表行与阅读页都能改（整理是扫列表的动作） |
| 检索 | `searchText` 列 + GIN 表达式索引 + `lib/documents/search.ts` | 切词只认 `lib/search/tokenize.ts`（中文词 + bigram 双份，词典外的词靠 bigram 召回）；SQL 里的 `'simple'::regconfig` 必须与 `prisma/sql/doc-search-index.sql` **逐字一致**，否则不走索引；默认按最近修改，`?sort=relevance` 才按 `ts_rank` |
| 版本 | `DocumentRevision` + `lib/documents/revisions.ts` | 只在**手动 / 回滚前 / 发布 / 定稿**写；自动版本留 30 条，**手动版永久**；回滚前先存一条（回滚本身可撤回） |
| 撤销 | `DocEditor` 的 5 秒 toast | 只做"删块可撤销"，不做整篇 undo（与自动保存、多标签页天然冲突） |
| 导出 | `/api/documents/[id]/export?format=md` + 打印样式 | 导出必须与 `content` **逐字相等**（一旦拼装就说明正文混了东西）；打印靠 `print:hidden` + `break-inside-avoid` |
| 分享 | `DocSnapshot` + `/p/[shareId]` | 快照冻结（改稿不影响已发链接）；重复发布复用同一 `shareId`；分享页不包 Provider（`INERT`） |

两条一并遵守：**派生数据在写入点一起算**（`blocks` / `searchText` 随 content 更新，`docWriteData` 与 `PATCH` 两处）；
历史文档的 `searchText` 用 `npx tsx scripts/backfill-doc-search.ts` 回填（幂等）。

### 5.5 对话缓存（TanStack Query）

对话的**消息**不走 RSC props，走 Query。四条路径分别落在哪：

| 场景 | 走哪条路 |
| --- | --- |
| 首屏（刷新 / 分享进入） | `page.tsx` 服务端预取（直查库）→ `dehydrate` → 客户端首帧命中，不 loading |
| 切换对话 | 命中内存缓存，不发请求（staleTime 5min） |
| 刷新 | 走 SSR 预取；IndexedDB 里那份更旧，不会被采用 |
| 断网时切换对话 | IndexedDB 兜底 ← 这才是持久化的作用，不是"刷新更快" |

三条硬规矩：

1. **服务端 QueryClient 每次请求新建**（`makeQueryClient()`）：Node 里模块级单例会跨用户串数据。
2. **失效方式按"数据被怎么读"分**：挂载那一刻初始化一次、之后不再读的（对话消息）
   **必须** `setQueryData` 写最新值（invalidate 只是标 stale，旧数据一进去就出不来）；
   每次渲染都读的列表（侧边栏 / 文档列表）`invalidate` 即可。删除一律 `removeQueries`
   ——浏览器后退是真实场景，留着缓存会显示一条已删的对话。
   **改了缓存里的数据结构就改 `CACHE_BUSTER`**（`src/lib/query-client.ts`）。
3. **取数函数有两份**（`queries/conversation.ts` 客户端 fetch / `.server.ts` 服务端查库），
   改消息结构时两处一起改。

> 别把"刷新秒开"算到 IndexedDB 头上：那是**服务端预取**做到的（磁盘那份反而更旧，
> 合并时按 `dataUpdatedAt` 比较，不会覆盖新的）。
> 完整方案、五步实施记录与侧边栏占位的细节见 `docs/05-对话与Agent/对话缓存方案.md`（§13 / §14）。

### 5.6 `key` 的范围要收到最小

`useChatStream` 的消息状态只在挂载那一刻初始化，所以切换对话**必须**重挂——但**只有它需要**。
以前 `key` 加在整个 `ChatPanel` 上，顶栏、侧边栏全跟着重建：搜索词清空、列表滚回顶部。
现在是三层，`key` 只加在最内层：

```
ChatPanel（外壳）   取数；不重挂（queryKey 变了，useQuery 自己会换数据）
└ ChatPanelInner   顶栏（模型选择）+ 侧边栏；不重挂
  └ ChatStream     key={conversationId}；唯一重挂的部分
```

代价与两条教训：

- 顶栏要显示的值（标题 / 保存状态 / 用量）**产生在重挂的部分、消费在不重挂的部分**，
  所以 `ChatStream` 用 `onMetaChange` 上报 `StreamMeta`；切换对话时上层还要立即作废上一份，
  否则顶栏会闪一帧**上一个对话**的标题（用"渲染时调整 state"处理）。
- **会被重挂的组件不要自己 fetch**：走缓存，重挂直接命中，既不等也不请求（见 §8.9）。
- **`key` 只包真正需要重新初始化的那部分**，别顺手把 UI 状态（搜索词、展开、滚动位置）搭进去。

调试：`pnpm dev` 后左下角有 devtools 浮标，看 query 的 `fresh` / `stale` / `fetching` 标签
比数请求快（生产不加载）。

### 5.8 按需注入（提示词 / 工具）

**一句话：提示词按本轮输入裁剪，工具是全量注入。** 详见 `docs/01-渲染与块管线/按需注入-提示词与工具.md`。

三道闸门，越早越硬（L0 没过则 L1/L2 连看都看不到）：

| 层 | 位置 | 判据 |
| --- | --- | --- |
| L0 加载期门禁 | `registry.registerPack` | 缺能力 / `LOOM_DISABLE_PACKS` / `register()` 抛错 → 块与工具不进注册表 |
| L1 模型 / 网关能力 | `/api/chat` 每次请求 | `supportsTools === true`；网关不认 `tools` 时去掉工具重试一次（只在启动阶段），**并记住结论**（`lib/chat/tool-gate.ts`，下次不再白撞 400） |
| L2 本轮输入 | `buildChatSystemPrompt(userText)` | `INTENT_RULES` / `PAGE_INTENT` 关键词 **∪ BM25 词法检索**（`lexicalComponentPicks`）+ 签名上限 6 |

改动时最容易踩的五点（理由与实测数据见 `docs/01-渲染与块管线/按需注入-提示词与工具.md`）：

1. **第八节（整页提案）只有命中 `PAGE_INTENT` 才注入**——挪回"总是注入"会把模型往
   "答什么都生成一张落地页"上带。
2. **手写围栏那节删不掉**：提示词在客户端生成，而"支不支持工具"只有服务端知道，
   所以工具优先与手写兜底两条路都得教。
3. **组件清单是两级的**：索引行永远全给，props 签名只给预取命中的 kind
   （或注册表 ≤ `FULL_DETAIL_LIMIT=6` 时全给）。别改回全量签名。
4. **签名预取是两条路取并集**：`INTENT_RULES` 正则 ∪ `lexicalComponentPicks()`
   （MiniSearch BM25，门槛是"最高分 × 0.3"的相对值）。词法那条路只是锦上添花，
   异常一律 try/catch 兜住，退化成只有正则命中。
5. **围栏示例也按需**（`pickFenceKinds`）：两条例外不许删——**保底**（什么都没命中时
   至少留 `table` + `chart`）、**component**（命中任一组件就必须给完整围栏示例）。

> `BlockSpec.description` 会被注入提示词，它不是注释：写"什么时候用它"比"它是什么"有用，
> 它同时是 BM25 的检索字段。组件签名的完整策略见 `docs/01-渲染与块管线/组件签名获取策略.md`。

### 5.9 可观测性（静默失效的唯一抓手）

这套系统里有好几处**失败了但没人看得到**：围栏写坏退化成源码文本、组件签名没喂进去
模型就不用那个块、`emit_component` props 写错被自愈掉了。所以所有静默路径都要打事件：
`src/lib/observability.ts`，一行一条 JSON、前缀 `[loom]`，`grep "[loom]"` 即可读。

**分层、级别、schema、turn 上下文、环境变量全在 `docs/06-工程与基础设施/可观测性方案.md`**（P0 + P1 已实施）。

事件清单（语义稳定，改名要连 `verify/observability.test.ts` 一起改）：

| 事件 | 回答什么 |
| --- | --- |
| `chat.tools` | 本轮带没带工具（`gateway_rejected_tools` = 网关不认 tools） |
| `tool.call` | 每次工具调用的结果：block / invalid_args / unknown_tool / error |
| `component.describe` | 模型在猜哪些 kind（`unknown` 里是没注册的） |
| `component.emit` | 组件块成功率：ok / invalid_props（带原因）/ unregistered |
| `block.degraded` | **静默降级的唯一信号**（围栏写坏，带原因与字段路径） |
| `prompt.picks` | 本轮预取挑中了什么 + 提示词长度 |
| `mcp.start` / `mcp.tool` / `mcp.search_mode` | MCP 出口：身份绑定结果 / 每次工具调用（outcome + 耗时）/ 检索 hybrid 还是 lexical 降级 |
| `wiki.clip` | 网页剪藏：ok / duplicate（幂等命中）/ error（reason：invalid_url / private_address / fetch_failed / too_large / not_html / extract_failed） |

四条硬规矩：

1. **只记结构与原因，不记内容**（不落正文、不落 props 文案）。要定位靠 `reason` + `issues`。
2. **服务端常开，客户端只在开发模式打**（`observability.ts` 的 `enabled()`）。
3. **流式中被反复解析的路径用 `logEventOnce`**（一条坏围栏会被重解析几十次）。
4. **换日志后端只改 sink**（`installSink()`），别改调用点。

常用：`grep '"turnId":"xxx"'`（某一轮）/ `'"conversationId":"xxx"'`（整段对话）/
`LOOM_LOG_LEVEL=warn pnpm dev`（只看异常）；成功率汇总
`pnpm log:emit-stats <日志>`（不传参数读 stdin）。

> 想调提示词/清单之前先查这些事件：它们能区分"模型不想用"和"我们没喂进去"。
> 回归：`npx vitest run verify/observability.test.ts`。

---

## 6. 主题色与样式约定（重要）

**唯一来源：`src/lib/theme/tokens.ts`。** `mode.ts` 只留三态类型与存储键，
明暗机制由 next-themes 接管（细节见 `docs/06-工程与基础设施/主题色与明暗模式.md`）。
不要在任何其它地方写颜色字面量——包括 `globals.css`、组件内联 `style`、SVG 属性。

| 场景 | 用什么 |
| --- | --- |
| 按钮底 / 聚焦环 | `--primary`（赭金 30°，600 步进，白字 5.22:1；链接压在素麻上 4.74:1） |
| Logo / 渐变 / 光晕 / 织线 | `--brand`（更亮）——**不承载正文** |
| 装饰位置（卡片底、徽章、图标容器、图表数据系列） | 中性灰阶，**禁止用品牌色** |
| 功能色（成功 / 警告 / 错误） | 各自独立值，不并入品牌色系 |
| 织机符号（梭标 / 缝合线 / 经线纹理） | `--thread` / `--warp` / `--cloth-line`（均随色板旋转），工具类 `weave-field` / `cloth-surface` / `selvedge` |
| 页面区块（hero / features …） | 只引用 `--loom-*`，不要写死色值 |
| **图表 / 画布**（ChartBlock / CanvasBlock） | `--chart-1..5` / `--chart-grid` / `--chart-axis`，**必须是变量**（赭调灰阶，两套模式翻转） |
| 外观预设（设置 → 外观） | 默认「赭金」= 恒等变换；换色板按**名单**旋转（`LIGHT_ROTATE_VARS` / `DARK_ROTATE_VARS`），素麻布面恒为亚麻、夜织表面换温但压饱和 |
| 色卡、提示词示例色 | `BRAND_HEX` / `NEUTRAL_HEX`（这些位置喂不进 CSS 变量） |

四条硬规矩：

1. **改主题色改 `tokens.ts` 一处**，整套（应用 + 色板派生 + 阴影）自动跟随；
   新增颜色先归类（品牌 / 中性 / 功能 / 织机）再加进去，不要就地写字面量。
2. **图表色不能是常量**（2026-11-01 的 bug：`NEUTRAL_HEX` 在深色下接近黑、压在近黑
   卡片上看不见）。系列色用 `--chart-1..5` 且**两套模式必须不同**；SVG 里用**内联 style**
   （attribute 对 `var()` 支持不可靠），回退值写 HSL 分量而不是 hex。
3. **调底色是联动的**：压暗 `--background` 会把文字对比度一起压下去，
   `--muted-foreground` 最先掉出 AA（4.5:1），`--border` 要跟一档。
4. **双表面语义**：素麻（浅，暖布面）不随色板旋转，夜织（深，暖黑）随色板换温但表面饱和度
   被阻尼；`.dark` 不覆盖 `--loom-*`（区块长相由语义变量决定）。**品牌色相与布面同属暖段
   （30° vs 35–42°），"哪些变量参与旋转"只能靠显式名单判定，不要写回色相区间推断**。
   色板换装归 `verify/appearance.test.ts` 把守，鲁姆丝线的补偿滤镜归 `verify/mascot.test.ts`。
5. **字号阶梯与圆角语义**：`text-3xs`(10) 角标 / `text-2xs`(11) 辅助 / `text-xs`(12) caption /
   `text-sm`(14) 正文与控件；圆角 控件 `md`(10) / 面板 `lg`=`xl`(12，统一写 `xl`) / 浮层 `2xl`(16) /
   胶囊 `full`。**新代码禁用 `text-[Npx]` 与 `rounded-[…]`**，`theme-tokens.test.ts` 全库扫描把守。

派生关系、Tailwind 落地、首页背景层（`.cosmic-field`）、明暗模式机制的细节见
`docs/06-工程与基础设施/主题色与明暗模式.md`。守着这些的是 `npx vitest run verify/theme-tokens.test.ts`。

### 6.1 布局与信息架构规范（知识视图，重要）

适用于 `/docs`、`/docs/wiki`、`/docs/[id]` 以及所有"列表 + 详情"式知识页面。
完整线框、组件规范与分批计划见 `docs/04-知识区与Wiki/知识视图布局优化方案.md`。

**四条硬规矩**：

1. **三栏优先，不铺单列长龙**：宽屏 = 左导航（分类/目录，180–200px）+ 中主内容
   + 右信息栏（280–300px，sticky）。中栏对象用 `repeat(auto-fill, minmax(...))`
   网格铺开，**禁止每个主题/文档独占一整行**（除非它确实是本屏唯一主内容）。
2. **一屏一问，首屏不堆档案**：首屏只回答"今天有什么 + 库里有哪几个主题"。
   未归档、全量清单、派生目录默认折叠或放到第二屏；空状态必须收缩成提示带，
   不允许空 hero 占大块版面。
3. **同一信息只出现一次**：主题网格就是目录；分类只放导航/筛选；最近编译只放右栏
   3 条；统计收成一行微缩文字。新增区块前先问：这是不是已有信息的第二次展示？
4. **渐进披露**：卡片摘要最多 2 行、标签最多 3 个；元信息进右栏 infobox 或展开层；
   hover 浮层只能是增强，不能是唯一入口（触屏/键盘必须可达）。

**视觉与动效**：

- 主题/文档瓦片高 116–128px，标题最多 2 行；正文阅读宽约 720px。
- 动效只做入场错峰（160–180ms）、hover 抬升 2px（120ms）、筛选淡入、
  折叠展开（200ms）；必须支持 `prefers-reduced-motion` 降级。
- 禁止自动轮播、无限呼吸动画、纯装饰的持续动画。
- 不造假视觉：没有封面图就不放图；分类色从 `--chart-1..5` 确定性取，
  分类图标用 lucide 确定性映射，禁止图片占位与 emoji 图标。

**动版面前的自检**：

- 1440×900 首屏能看见主要对象，且没有任何一个全宽列表超过 5 行？
- 有没有同一批主题/文档被两个区块重复列出？
- 空状态收缩了吗？<1024px 右栏是否降级到主内容之后？
- 只用了 tokens 颜色？没有 `text-[Npx]` / `rounded-[…]`？

---

## 7. 硬规矩

1. **扩展只从 `@/lib/extensions` 导入**（§8.1）；新增扩展文件后在 `src/extensions/index.ts`
   加一行 import，否则不会被加载。
2. **新增块必须给 `example` 与 `description`**，example 必须通过自己的 schema。
   两者都进提示词：`description` 写"什么时候用它"，不要写"它是什么"（§5.8）。
3. **颜色只在 `tokens.ts` 改**（§6）；**块的 schema 是唯一事实来源**，表单字段用 `zodToFields` 派生。
4. **流式渲染改动要验证增量解析**（`verify/blocks-parser-incremental.ts`）：块 id 跨帧稳定。
5. **工件线已退役（2026-12-03），不要复活**：`/workspace`、`/projects`、`artifact` 块与
   「转工件」入口都不要再加回来——内容的沉淀在文档，「能编辑」的职责在对话与文档写路径。
6. **首页文案只在 `src/content/landing.ts` 改**；数量从 `registryStats()` 实时读，别写死。
7. **服务端 QueryClient 必须每次请求新建**（`makeQueryClient()`），绝不用模块级单例（§5.5）。
8. **改了缓存数据结构就改 `CACHE_BUSTER`**；失效时"挂载时初始化一次"的状态（对话消息）
   必须 `setQueryData` 写最新值，列表可 invalidate，删除一律 `removeQueries`（§5.5）。
9. **取数函数有两份**（客户端 fetch / 服务端查库），改消息结构时两处一起改。
10. **提交前**：`npx tsc --noEmit` + `pnpm verify`（或 `pnpm verify -- 名字` 只跑相关的）；
    涉及扩展加载的还要真起一次服务（§3）。
    不需要每次都跑完整构建（只在新增扩展 / 块 / 页面时）。
11. **改 `system-prompt.ts` / `block-examples.ts` / `block-catalog.ts` 后必跑**
    `npx vitest run verify/prompt-engineering.test.ts`；不要把"产出整页"写回提示词主线（§5.8）。
    改提示词里的**手写示例**时，顺手加一条断言锁住它——示例是模型照抄的对象，
    写错的示例比没有示例更糟（真实故障：示例把 `doors[].at` 写成 `[0,0,-5]`，
    模型照抄后整块降级，见 `docs/02-3D与世界块/世界块能力方案.md` §13.13）。
12. **新增"会静默失败的路径"必须打事件**（§5.9）：解析失败、校验失败、预取没命中都要
    `logEvent`，且只记结构与原因。改完跑 `npx vitest run verify/observability.test.ts`。
13. **知识视图动版面前先过布局规范（§6.1）**：列表/详情/首页不允许"每个对象占一整行、
    同一信息重复多次、未归档清单吃满首屏"的旧版式。改完按 §6.1 的四条硬规矩与自检清单
    走一遍；完整线框见 `docs/04-知识区与Wiki/知识视图布局优化方案.md`。
14. **业务概念先落领域模块，不在调用点各写一份**：文档分类 / 正式性 / 简报 / 可见性 /
    任务状态 / 提案状态 / 指标，必须先有 `src/lib/<domain>/*` 的唯一来源。同一概念需要 SQL 与内存
    两种形态时，由同一组常量派生，并加等价性测试（参考 `documents/taxonomy.ts`）。
15. **页面与组件不得自拼业务口径**：统计、状态分组、来源可见性只能消费共享读模型或派生
    函数；已存在读模型的领域数据（如任务台的状态分组）不允许页面再直接 `prisma` 查一遍。
16. **枚举映射必须穷尽**：状态 / 类型映射用 `Record<Union, …>`，新增枚举值必须编译报错；
    禁止用 `Record<string, …>` 兜底状态表（未知值只允许集中在一处降级并记录日志）。
17. **`take` 不是业务全集**：列表上限只能返回 `truncated/hasMore` 并在 UI 诚实标注；
    不得用固定 `take` 的结果参与计数、查重、覆盖判定或活跃任务判断。
18. **遇到第二份重复逻辑，先抽取再继续**：本批次内完成收敛，不允许"先复制一份、以后再说"；
    发现旧架构不合理时，先在本批次提出并修正，再叠加新功能。

---

## 8. 已经踩过的坑

**8.1 扩展入口的循环依赖（真实线上故障）**
barrel（`lib/extensions/index.ts`）曾经还 `export * from "./loader"`，而 `loader.ts` 顶层
`import "@/extensions"`；扩展文件再 `import "@/lib/extensions"` 就成环 → `registerPack === undefined`。
修法：barrel 只导出无副作用的 `types` / `registry`；框架内部用 `@/lib/extensions/loader`，
扩展作者用 `@/lib/extensions`。`verify/packs.ts` 有三条守卫，改回去会立刻红。
详见 `docs/01-渲染与块管线/故障-扩展入口的循环依赖.md`。

**8.2 消息同步必须幂等**
按 id upsert（不是 append）。否则重发 / 刷新 / 快速连发会产出重复消息或丢块索引。

**8.3 网关不认 `tools`**
部分 OpenAI-兼容网关收到 `tools` 直接 400。`/api/chat` 在启动阶段去掉工具重试一次
（此时还没吐出一个字节）。不要只靠 `supportsTools` 标记去猜。

**8.4 排序里的 `indexOf` 返回 -1**
`artifact` 不在布局区块顺序表里，直接排序会因 -1 最小而**排到第一位**。
任何"按名单排序"的地方都要先处理 -1。

**8.5 `DATABASE_URL` 要放 `.env`，不能放 `.env.local`**
Prisma CLI 只读 `.env`，不读 `.env.local`（那是 Next 的约定）。放错的表现是：
`pnpm db:migrate` 报"环境变量找不到"，而 `pnpm dev` 一切正常——两边行为不一致，很查错方向。
`src/lib/db.ts` 在缺失时兜底成不含密码的 localhost 串，让报错落在"认证失败"而不是"变量没配"。

**8.6 `.next` 残留会骗过 tsc**
删掉页面后 `.next/types` 里还有旧类型文件，`tsc --noEmit` 报"找不到模块"。
`Remove-Item -Recurse .next` 后重新 build 即可。

**8.7 客户端缓存不更新 = 编辑看起来丢了**
保存成功但缓存还是旧数据时，切走再切回会看到**编辑前**的内容；即使后台拉到新数据，
`ChatPanel` 已挂载完、`useState` 不会再读，**显示不会自动修正**。所以保存后必须
`setQueryData` 直接写（§5.5）。详见 `docs/05-对话与Agent/对话缓存方案.md` §13.6。

**8.8 `prefetchQuery` 在 5.105.0 已弃用**
`@tanstack/query-core@5.105.0` 把 `prefetchQuery` / `fetchQuery` 标了 `@deprecated`，替代是
`queryClient.query(options)`（要忽略错误就 `.catch(noop)`），下个大版本移除。语义等价，换一下即可
——IDE 会在调用处画删除线，但 `tsc` 不报错（它只是警告），容易漏掉。

**8.9 被 `key` 重挂的组件不要自己 fetch**
侧边栏自己 `useState` 存列表、挂载时 fetch，而它在 `key={conversationId}` 子树里
→ 每次切换都被重挂 → 每次都 loading、都发两个请求。改成走 `useQuery` 后重挂直接命中（§5.6）。

这类问题的特征是：**只在切换 / 导航时出现，刷新时反而正常**（刷新走 SSR 预取，与重挂无关），
容易误判成"只是网络慢"。

**8.10 Prisma Client 变空壳不是"过期"，是生成物丢了**
报错长这样：`类型"PrismaClient<PrismaClientOptions, never, DefaultArgs>"上不存在属性"document"`。
第二个泛型 `never` = **没有任何模型委托**，所以 `prisma.document` 不存在不是拼写问题。

成因：Prisma Client 是生成物，不在 lockfile 保护范围里。`pnpm install/add` 会重建 `node_modules`，
`.pnpm/@prisma+client@…/node_modules/.prisma/client` 随之消失；而 `postinstall: prisma generate`
只在 install **完整跑完**时才执行。本机有安全删除守卫，会在 hoist 阶段拦断 pnpm —— 于是客户端空壳，
全项目 `prisma.*` 爆红，运行时报 500。

判断口诀：**看到 `never` 先 `pnpm db:generate`，不要改业务代码**。
另外：生成后编辑器仍有红线 → `TypeScript: Restart TS Server`；dev 还开着 → 重启 dev。

已经兜底：`pnpm dev` / `pnpm build` 会先跑 `scripts/ensure-prisma.ts`（存在时 <50ms，缺失才生成）。

试过"一劳永逸"的写法——把 generator `output` 指到 `src/generated/prisma`，让生成物躲开 node_modules
重建。**在这套环境行不通**：`next build` 报
`EPERM: operation not permitted, scandir 'C:\Users\Lenovo\Application Data'`——webpack 静态追踪生成物里的
动态 require 时，顺着 pnpm 的真实路径扫进了用户目录，撞上 Windows 的兼容性 junction。
对照实验（改回默认 output 立即构建成功）确认过，所以保留默认 output，只加自检。

---

## 9. 当前状态

**长期方向**：智库定位与三条理念见 §1；权威出处 `docs/00-总览与理念/智库理念与LLM-Wiki融合.md`。
六阶段路线见 README「项目方向」——一（富渲染对话）、二（文档载体）、
四（上下文语义 P0–P2）已完成，三（自托管底座）登录/隔离/演示部署已落地，
五（团队协作）**P0 共享 ACL + P1 评论/活动流已实施**（见 `docs/03-文档系统与协作/团队协作方案.md`，
presence 与实时同编未做），六（Agent 编排）**A0–A4 已实施**（任务模型 / worker /
收件箱整理 + 任务台 / 文档体检与编辑提案签收 / 每日简报 + 调度 / 主题页编译，2026-12-03；
阶段六路线到此全部落地，检索信号选题等后置项见方案 §八表）
（`docs/05-对话与Agent/Agent编排方案.md`：指令下发 / 提案签收 / 收件箱整理 / 体检 / 简报 / 主题页编译）。
智库能力层 P0–P3 与感知层四阶段均已实施（`docs/04-知识区与Wiki/智库实施方案.md`、`docs/04-知识区与Wiki/智库可感知方案.md`）。
外部上下文源 **P0 网页剪藏已实施（2026-12-03）**：`/docs` 工具条「剪藏」→ Inbox 草稿
（带出处与原文链接），复用 import 落库管线；P1 RSS / P2 Notion 未排期
（`docs/05-对话与Agent/外部上下文源方案.md`）。
新功能先过三条理念，再对号入座，别跳步。

路线文档五个核心任务**全部完成**：块可交互 + 回流、就地编辑回写、工具产出块、表格/表单块、
成功率工程 + 扩展包机制。工件工作台已随工件线退役（2026-12-03，见 §5.4）。

**UI 重构（2026-12-03）**：素麻/夜织双主题、织机壳 + 左轨导航、首页交互织机与知识织锦、
⌘K 命令面板、Radix + cmdk 原语收编、字号/圆角阶梯全部落地（P1–P7，方案与批次记录见
`docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md` §10）。

**文档系统（P0–P2）已全部实施**：定稿 / 可写 / 目录 / 标签 / 检索 / 版本 / 导出 / 分享。
动 `src/lib/documents/*` 前看 §10 的文档系统三篇。

**登录与多用户隔离已实施**：邮箱魔法链接（better-auth，`/login` + `/api/auth`），
数据按用户隔离。上线前其余事项（chat 防护、运维、合规）见 `docs/06-工程与基础设施/上线前准备方案.md`。

**刻意不做**（有触发条件，别提前做，尤其"引用来源块"——没有检索时做引用等于教模型编出处）：
接真实数据源 / 可运行代码预览块 / 引用来源块 / 事件回传 `emit`（等第二个消费者）。
理由与触发条件见 `docs/00-总览与理念/未来可能的扩展（暂不做）.md`。

**对话缓存（2026-10-30）**：方案五步全部实施完（取数接口、客户端 `useQuery`、SSR 预取、
IndexedDB 持久化、失效）。消息走 Query 而不是 RSC props。动这块前看 §5.5 与
`docs/05-对话与Agent/对话缓存方案.md` §13。

**提示词回到对话本体（2026-10-31）**：`system-prompt.ts` 主线改成**富渲染 / 富交互 / 可扩展对话**，
"生成整页"降级为按需（命中 `PAGE_INTENT` 才注入）。工具侧仍全量注入，别提前加选择器（§5.8）。

**组件签名获取策略（2026-11-01，Phase 0/1/2 已实施）**：索引行永远全给，**props 签名分两级**——
预取（正则 ∪ BM25）命中才给，没命中的 kind **不许用**（禁止凭名字猜 props）；
有工具时模型可 `describe_component` → `emit_component`（服务端 Zod 校验），
没工具时降级 Markdown / 完整示例围栏。详见 `docs/01-渲染与块管线/组件签名获取策略.md`。

**可观测性 P0 + P1（2026-11-02 已提交）**：门面层加级别 / schema 版本 / turn 上下文 / sink 抽象，
服务端输出层换成 pino（装配点只在 `instrumentation.ts`）。详见 §5.9 与 `docs/06-工程与基础设施/可观测性方案.md`。

---

## 10. 文档索引

> 完整分类索引（按 7 个业务域 + 状态分组，含状态图例）见 [`docs/README.md`](docs/README.md)。
> 下表是 Agent 改代码前的速查，按业务域分组；新增 / 归档文档时同步更新本表与 `docs/README.md`。

### 00 · 总览与理念

| 文档 | 什么时候看 |
| --- | --- |
| `docs/00-总览与理念/项目计划书.md` | **新人入门第一份**：项目定位、目标形态、技术地图、红线与优化起点（本页之前的「人话版」） |
| `docs/00-总览与理念/定位与差异化.md` | 对外口径与阶段取舍依据：与 Outline/飞书的定位差异（AI 是第一作者、文档反哺 AI、权限对 AI 生效） |
| `docs/00-总览与理念/智库理念与LLM-Wiki融合.md` | **三条产品理念的权威出处 + LLM Wiki 方向**（前置编译/长效沉淀/动态迭代/零检索查询，与现有 RAG 互补：RAG 管长尾、Wiki 管高频，§五 五操作与 Loom 对位、§七 落地路径、§八 已拍板决策）。做 AI 整理归档/主题页/文档相关联功能前必读 |
| `docs/00-总览与理念/项目依赖图.md` | 想看模块依赖关系 |
| `docs/00-总览与理念/相关论文选编.md` | 契合 Loom 方向的权威论文清单（引用背书） |
| `docs/00-总览与理念/未来可能的扩展（暂不做）.md` | 有人提议做那四项时 |

### 01 · 渲染与块管线

| 文档 | 什么时候看 |
| --- | --- |
| `docs/01-渲染与块管线/项目运作机制与块渲染管线.md` | 想理解完整链路（输入 → 流 → 解析 → 渲染） |
| `docs/01-渲染与块管线/富交互与块能力扩展路线.md` | 想看五个任务的路线与设计取舍 |
| `docs/01-渲染与块管线/任务3-块由工具产出.md` | 改 / 加"AI 可调用工具"时 |
| `docs/01-渲染与块管线/任务5-成功率与扩展包.md` | 改提示词、示例、扩展包时 |
| `docs/01-渲染与块管线/流式渲染机制与优化.md` | 动 `blocks-parser` / `markdown` / 流式提交与滚动时（六层链路 + 每层实测与代价） |
| `docs/01-渲染与块管线/AI如何决定渲染什么.md` | 模型视角：它只知道提示词里写的那点东西 |
| `docs/01-渲染与块管线/按需注入-提示词与工具.md` | 改系统提示词 / 块清单 / 工具清单，或问"按需注入怎么做的"时 |
| `docs/01-渲染与块管线/组件签名获取策略.md` | 动组件清单 / `describe_component` / `emit_component` / 签名预取时 |
| `docs/01-渲染与块管线/块编辑方案.md` | **动块编辑/编辑表单前必读**：可编辑面（editSchema，"编辑面板给意图，追问给结构"）、保存 safeParse + diff + editValidate 兜底、面板锚定浮层与 panel-pop 动画、canvas 图元点选高亮与正交字段列表（P0–P2 已实施） |
| `docs/01-渲染与块管线/块个性化定制方案.md` | 动块取色/默认值/偏好注入前先看（**方案未实施**）：BlockPrefs 模型、applyBlockDefaults 渲染合并、生成注入与快照冻结；含与用户个性化系统的合流点清单 |
| `docs/01-渲染与块管线/块解析缓存.md` | 动块解析缓存命中 / 失效策略时（原 `block-cache`） |
| `docs/01-渲染与块管线/Canvas围栏裸数组解析容错.md` | `tryParseFence` 对 canvas 围栏的三次容错修复；改动集中在 `src/lib/chat/blocks-parser.ts` |
| `docs/01-渲染与块管线/画布块颜色修复记录.md` | 动 `canvas-color` / `CanvasBlock` 配色、或要在提示词里教新 CSS 变量时（黑块 bug 的根因与三层修复） |
| `docs/01-渲染与块管线/故障-扩展入口的循环依赖.md` | 扩展报 `undefined` 时 |

### 02 · 3D 与世界块

| 文档 | 什么时候看 |
| --- | --- |
| `docs/02-3D与世界块/Three.js三维能力方案.md` | 想给项目加 3D 能力时（`scene3d` 声明式场景块 + 与文档系统的结合，**已实施 2026-11-06**，含实施发现回填） |
| `docs/02-3D与世界块/scene3d体素结构扩展方案.md` | 想让 AI 表达 Minecraft 式方块结构时（scene3d 的体素扩展：ASCII 分层 + 图例，**P1+P2 已实施 2026-11-07**） |
| `docs/02-3D与世界块/游戏块能力方案.md` | 想在对话/文档里做可玩小游戏块时（scene3d 的交互扩展：世界是数据、规则是参数、引擎在渲染器；**G1 已实施 2026-11-15**，含"空白画面"故障复盘；**玩法层（collectible/hazard/rules/钥匙门/背包）已于 2026-11-16 下线**，恢复时从 git 历史找回；G3 沙箱未实施） |
| `docs/02-3D与世界块/世界块能力方案.md` | 动多房间 / 门 / 传送 / 世界会话（`src/lib/game/world-session.ts`、`LiveRoom`）时必读：**批 1 已实施并验收 2026-11-16**；§十三 是九轮真实使用复盘（几何容错三层、注册表与快照引用、组件级测试），§十四 是收尾结论与遗留 |
| `docs/02-3D与世界块/2D棋盘块能力方案.md` | `board` 块的 2D 交互扩展（**纯方案，未写代码、未装依赖**） |
| `docs/02-3D与世界块/画板方案.md` | 让「画」成为对话的输入与输出（**已评审定案，实施中**） |
| `docs/02-3D与世界块/虚拟形象方案.md` | 鲁姆 / Lum 像素蚕宝宝（**P0~P2 已完成**，P3 硬件暂缓） |

### 03 · 文档系统与协作

| 文档 | 什么时候看 |
| --- | --- |
| `docs/03-文档系统与协作/文档系统方案.md` | 动 `src/lib/documents/*` / `/api/documents` / `/docs` 时，或想推进 P2 目录与检索（**P0 + P1 已实施**：§12 定稿、§13 写路径；含开源编辑器选型与五条已定决策） |
| `docs/03-文档系统与协作/文档写路径实施说明.md` | 改文档写入（`serialize` / `patchBlockContent` / 自动保存 / 乐观锁）前必读：三条写路径各自的算法、不变量、代价 |
| `docs/03-文档系统与协作/文档系统P2方案.md` | 动目录 / 标签 / 检索 / 版本 / 分享时（**P2 已实施**，§9 是实施记录：六处实现时才想清楚的取舍） |
| `docs/03-文档系统与协作/上下文系统设计.md` | **阶段四开工方案（P0–P2 已实施 2026-11-15）**：对话→文档→语义化→混合检索→上下文注入对话；做 summary/chunk/向量/注入前必读，外部源只留接口 |
| `docs/03-文档系统与协作/上下文系统实现记录.md` | 动语义生成 / 切片 / embedding / 混合检索 / 注入链路时（**P0–P2 实施记录**：全流程图、时序图、踩坑、与设计的偏差） |
| `docs/03-文档系统与协作/团队协作方案.md` | **阶段五方案（P0 已实施）**：文档级共享 ACL、统一可见性谓词（`lib/documents/access.ts`——**新增任何文档读路径必须过闸**，回归 verify/team-collab.test.ts）、评论/通知/presence、实时同编的触发条件。动共享/权限/团队前必读 |
| `docs/03-文档系统与协作/文档编辑器升级方案.md` | **动文档编辑面（DocEditor/源码模式/保存撤销）前必读**：P0 撤销与保存体感、P1 slash/拖拽、P2 BlockNote 换编辑面（markdown 单一事实来源不动，拍板记录与往返无损验收在内）；**方案未实施** |
| `docs/03-文档系统与协作/文档编辑器优化方案.md` | **文档编辑面 P0–P2 已实施记录**：代码块皮肤/高亮、评论入口与右栏、历史快照与 diff、DocEditor/BlockNote 解耦；§十五 已拆成下面两份方向文档 |
| `docs/03-文档系统与协作/文档功能体验与扩展方案.md` | **单人面对文档的体验方向**：大纲、查找替换、图片/附件上传、移动端格式条、行号/换行、长文性能、导出打印、快捷键；做这些需求前先看 |
| `docs/03-文档系统与协作/实时协作优化方案.md` | **多人协作方向**：选区级评论、未读状态、presence、多标签冲突、统一渲染层评估、Yjs 实时同编（含触发条件）；动评论精度/在线状态/同编前必读 |

### 04 · 知识区与 Wiki

| 文档 | 什么时候看 |
| --- | --- |
| `docs/04-知识区与Wiki/智库实施方案.md` | **智库能力层 P0–P3（已实施）**：主题页/索引页 docKind、QUERY 三级注入、`wiki_upsert` 整理进 Inbox、SAVE 段落去重并入、LINT 脚本 + 事件、`[[双链]]` + 反链 + 图谱。动 `src/lib/wiki/*`、source 块、docKind 前必读 |
| `docs/04-知识区与Wiki/智库可感知方案.md` | **感知层四阶段（已实施）**：模板卡/状态行/演示种子、知识图谱 2D/3D、整理卡 + 鲁姆联动 + 注入横幅、Markdown 批量导入。动 `/docs/graph`、整理状态帧、导入管线前必读 |
| `docs/04-知识区与Wiki/Wiki知识库能力补强方案.md` | **Wiki 能力补强（已实施 2026-12-09）**：P0 摄入归并/矛盾标记/缺失互链/疑似矛盾，P1 索引页自动维护与人改冻结、主题页结构校验，P2 编译页整页注入与规模导航，P3 自动体检开关与高频引用信号。动 `src/lib/wiki/*`、`context-pack*`、`lint`/`signals` 相关链路前必读 |
| `docs/04-知识区与Wiki/Wiki主界面重构方案.md` | **Wiki 主界面重构（P0–P2 已实施 2026-12-09）**：参考 minecraft.wiki 的「空间 Tab + 常驻左栏 + 分类门户 + 右栏更新流」；`/docs` 308 进 Wiki、列表迁 `/docs/all`；新增 `/docs/wiki/c/<key>`、`/docs/wiki/search`、`/docs/wiki/updates`；synthesis/index 文章套左栏壳；index.md 降级为「完整索引」工具。动文档区路由/`src/components/wiki/*`/`src/lib/wiki/navigation.ts`/导航前必读；§十四 是实施记录与偏差 |
| `docs/04-知识区与Wiki/主题视图与分层知识图谱方案.md` | **wiki 可视化（P0–P2 已实施 2026-12-07）**：`/docs/wiki` 统一主题页（今日上下文从工作台迁入、重要主题、分类导航、主题卡/待编译红链/未归档/派生目录）+ 知识图谱改"主题外层 + 文档内层"（默认主题概览、文档弱化、文档间边默认隐藏）。动 `/docs` 视图、`/today` 简报块、`/api/wiki/graph`、`src/lib/wiki/{topics,topic-graph,load}.ts`、`src/lib/agent/clusters.ts` 前必读 |
| `docs/04-知识区与Wiki/知识视图布局优化方案.md` | **布局体验优化（L0–L4 已实施 2026-12-07）**：Wiki 首页三栏 + 瓦片矩阵 + 未归档折叠；文档列表按天分组网格/列表双视图 + 右栏；文档详情元信息前置信息带（因编辑器已有右侧旁注栏，未再加第三栏）；动效与降级规范。动 `WikiHome.tsx`、`DocCardGrid.tsx`、`/docs/[id]` 排版前必读；§十三 是实施记录与偏差 |
| `docs/04-知识区与Wiki/知识区三视图统一方案.md` | **知识区三视图统一与差异化（设计方案，未实施）**：把 Wiki / 文档阅读 / 图谱定义为同一知识区的三种镜头；取消顶部空间 Tab、改空间选择器 + 面包屑；阅读页常驻左栏（目录 / 同空间 / 关系），大纲从右栏迁出；图谱去掉常驻左栏、改浮动工具条与来源返回。动文档区导航、`/docs/[id]` 阅读布局、`/docs/graph` 壳层前必读 |
| `docs/04-知识区与Wiki/知识库左栏与搜索优化方案.md` | **知识库左栏与搜索体验（设计方案，未实施）**：分类门户 404 的根因（Next 15.5 动态参数 percent-encode）、待整理改独立页、工具与维护与任务台的职责边界（体检/签收/过期重编译留在 `/today`）、搜索摘要清洗与高亮。动 `KnowledgeSidebar`、`/docs/wiki/c/[key]`、`/docs/wiki/search` 前必读 |
| `docs/04-知识区与Wiki/主题页编译一致性与自动化方案.md` | **主题页编译一致性 + 自动化（设计方案，未实施）**：并入提案漏写 `sourceDocIds`、标签覆盖掩盖真实归属、来源数/知识树/索引三层割裂的诊断；P0 一致性（并入携带来源、强/弱归属拆分、待并入入口、素材收窄、索引可观测、存量回填）、P1 自动编译（确定性归属 + 防抖批量）、P2 队列（事件唤醒 + DB 出队表 vs pg-boss）。动 `wiki_compile`、`propose_edit` 签收、`topics.ts` 覆盖口径、`precompute.ts` 编译素材前必读 |

### 05 · 对话与 Agent

| 文档 | 什么时候看 |
| --- | --- |
| `docs/05-对话与Agent/Agent编排方案.md` | **阶段六方案（A0–A4 已实施 2026-12-03）**：Agent 任务（指令）/ 提案 / 签收三层；`AgentTask`+`AgentProposal` 数据模型、worker 运行时、KB 工具面、四类任务（收件箱整理/体检/简报/主题页编译）、调度与预算、开源参考。**Agent 永不直接改定稿文档，只产提案**；§十三有 A0–A4 实施记录、验收数据与偏差清单 |
| `docs/05-对话与Agent/Agent编排优化建议.md` | 对 `Agent编排方案` 与 `src/lib/agent/*` 现状的核对与下一步方向（**评审稿，未实施**） |
| `docs/05-对话与Agent/对话与Agent边界收敛方案.md` | **对话与 Agent 是否重复、怎么收敛（评审稿，未实施）**：一个工作请求三种执行档位、唯一信任口径、对话任务卡状态回流、统一待处理读模型、今天=驾驶舱/任务台=工作台；动对话派发、待处理入口、`/today` 与 `/tasks` 分工前必读 |
| `docs/05-对话与Agent/对话检索工具方案.md` | **对话主动检索（P0 已实施 2026-12-09）**：给 AI 对话接入 `search_docs/read_doc/list_topics` 只读工具（复用 MCP handler），保留自动注入兜底；含预算/去重、状态帧、提示词与 source 规则、验收清单。动 `src/lib/chat/retrieval-tools.ts`、`/api/chat` 工具循环、对话提示词检索节前必读 |
| `docs/05-对话与Agent/对话输入栏工具条方案.md` | **对话输入卡片重构（P0–P3 已实施 2026-12-11）**：输入区独占整行、工具条贴卡片底部（+ 附件 / 画板 / 清空 / 存为文档 / 发送）、附件只留缩略图、「存为文档」按会话 id 条件出现、文本文件 chip 与发送时围栏拼接。动 `InputBar.tsx`、`BlockActions.tsx` 的会话级按钮、`src/lib/chat/file-attachments.ts` 前必读；§十二 是实施记录与偏差 |
| `docs/05-对话与Agent/对话缓存方案.md` | 动对话/消息缓存（§13 五步实施记录、§14 侧边栏占位细节）；§12 是 SQLite→PostgreSQL 迁移记录 |
| `docs/05-对话与Agent/外部使用与集成优化方案.md` | **外部使用与集成（P0–P2 已实施 2026-12-07，P3 预留）**：P0 修补三件套（反链 inbox、read_doc summary/offset、检索作用域与分页、structuredContent/instructions）、P1 新增 get_context/get_topic/get_related/list_docs、P2 save_to_inbox + HTTP/令牌 + REST 上下文端点、P3 飞书入口/出口。§十有实施记录、偏差与验收；动 `src/lib/mcp/*`、`/api/mcp`、`/settings/tokens` 前必读 |
| `docs/05-对话与Agent/MCP服务端方案.md` | **MCP 只读出口（已实施 2026-12-03）**：stdio + 直连库 + SDK、三件套 search_docs/read_doc/list_topics、`LOOM_MCP_USER` 绑身份、stdout 只走协议。动 `src/lib/mcp/*` / `scripts/mcp-server.ts` 前必读；§十一有实施记录与偏差 |
| `docs/05-对话与Agent/外部上下文源方案.md` | **外部内容进水口（P0 网页剪藏已实施 2026-12-03）**：信任级三档入口（自有转正 / 剪藏订阅进 Inbox / 实时数据走工具）、provenance 列、剪藏管线（readability+linkedom+turndown+gfm）、SSRF 防护；P1 RSS / P2 Notion 未排期；查询时联邦检索已废弃。做剪藏/订阅/外部导入前必读 |
| `docs/05-对话与Agent/外部内容投递入口方案.md` | **外部内容投递入口（D0–D4 已实施 2026-12-08）**：一套 Inbox 入库内核（`src/lib/inbox/ingest.ts`）+ 三类薄适配器——`/api/external/inbox`（正文投递）、`/api/external/clip`（URL 剪藏）、`extension/` 浏览器扩展（MV3，右键选中文字/整页）、iOS/Android 快捷指令、`pnpm inbox:mail` 邮件 IMAP 轮询（imapflow + mailparser）。含统一幂等键、写限流/`external.ingest` 审计、安全不变量；§十五有实施记录、偏差与验证。做投递端点、扩展、邮件入库前必读 |
| `docs/05-对话与Agent/移动端投递快捷指令.md` | **移动端投递（D2 已实施）**：iOS 快捷指令 / Android HTTP Shortcuts 配置步骤、两个端点的请求体、401/403/413/429 排错与令牌安全；不装 App 的分享面板入口 |

### 06 · 工程与基础设施

| 文档 | 什么时候看 |
| --- | --- |
| `docs/06-工程与基础设施/测试体系方案.md` | 动 `verify/`、或问"要不要加测试框架"时（P1 已实施：§10 是实施记录，§11 是待定提案） |
| `docs/06-工程与基础设施/可观测性方案.md` | 动 `src/lib/observability.ts`、加日志事件、查环境变量、或问"要不要上 pino / OTel"时 |
| `docs/06-工程与基础设施/主题色与明暗模式.md` | 动 `src/lib/theme/*`、改配色、改图表 / SVG 颜色、或碰明暗模式机制时 |
| `docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md` | **UI 重构与旧功能淘汰（P1–P7 已实施 2026-12-03）**：素麻/夜织双主题、织机壳 + 左轨、首页交互织机、Radix+cmdk 原语、字号/圆角阶梯、工件整页线拆除与 `/projects` 下线；§10 是七批实施记录。动 UI/交互件/落地页或问「工件/项目页去哪了」时看 |
| `docs/06-工程与基础设施/上线前准备方案.md` | 上线/内测前的准备：多用户隔离、chat 防护、环境管理、运维与合规（**P1 已实施 2026-11-08**；**P2 进行中**：临时演示部署 §八 + zod 4 升级 §7.1） |
| `docs/06-工程与基础设施/自托管与SaaS部署方案.md` | 部署形态：自托管怎么实现/将怎么 Docker 化、SaaS 主路（我部署运营、用户即开即用）、两种模式环境变量对照、任务清单 |
| `docs/06-工程与基础设施/技术难点与踩坑记录.md` | 排查历史问题前先看 |
| `docs/06-工程与基础设施/领域口径单一来源修复方案.md` | 文档分类 / 正式性 / 简报 / 任务状态 / 指标 / 上限语义（**P0–P6 已落地**）；动这些概念前必读 |

### 其他入口

| 文档 | 什么时候看 |
| --- | --- |
| `scripts/demo.ps1` | 临时演示部署：一键起隧道出公网链接（`pnpm demo`，前置与原理见方案 §八） |
| `PLAN.md` | 里程碑进度 |

---

## 11. 文档规范（写文档前先看这里）

**分工一句话：`docs/` 记"为什么"，AGENTS 记"现在必须照做的是什么"。**

| 该放哪 | 内容类型 |
| --- | --- |
| **AGENTS.md** | 结论、硬规矩、速查表、索引链接。**读完能动手**就够了 |
| **`docs/*.md`** | 方案对比与选型理由、实施过程、踩坑排错、验收清单、实测数据 |

判断标准：一段话是在解释**"为什么这么做 / 当时怎么排查出来的"** → 放 `docs/`；
是在说明**"现在必须遵守什么"** → 才留在 AGENTS。

几条具体规则：

1. **不复制**。同一件事只在一个地方详细写，另一处留一句结论 + 索引链接。
   AGENTS 里出现"详见 `docs/xxx.md`"之后，不要再展开论证。
2. **新增大块内容先看 `docs/` 有没有对应文档**：有 → 加索引；没有 → 先写进 `docs/`，
   AGENTS 只留链接与结论。
3. **叙事压缩成结论**。踩坑记录保留"`症状 → 原因 → 规则`"三件套即可，
   排查过程和试错路径属于 `docs/06-工程与基础设施/技术难点与踩坑记录.md`。
4. **表格优于段落**（速查页的定位），一条规则写一行，别写成长段落。
5. **改了行为就顺手改这一页**。文档过期比没有文档更糟——它会被当成对的。
6. 语言一律**简体中文**；代码注释与提交信息同样。

### 目录、状态与命名约定

7. **按业务域分目录**。`docs/` 下固定 7 个子目录（`00-总览与理念` … `06-工程与基础设施`），
   新文档按"它改动 / 解释哪一块代码"归入**主要域**；跨域归主域，**不要新建目录**。
   完整目录清单与每篇归属见 `docs/README.md`。
8. **顶部状态横幅**。每篇文档 H1 之后、正文之前，第一个 blockquote 行必须是
   `> 状态：<状态>`，取值仅限：`已实施` / `进行中` / `方案` / `记录` / `归档`
   （图例见 `docs/README.md`）。可在同一行追加 `｜记录日期` / 批次 / 实施记录指针等细节。
   **状态变化必须同步更新**：本横幅 + `docs/README.md` 状态列 + 本文件 §10 索引。
9. **命名**。文件名用中文描述性名称，与 H1 一致；不要用英文小写缩写
   （例：旧 `block-cache` 已改 `块解析缓存`）。方案 / 记录 / 故障等性质在文件名体现。
10. **链接**。文档间互连用相对路径（同目录 `./X.md`、跨目录 `../NN-域/X.md`）；
    源码与文档里引用统一写 `docs/NN-域/X.md`。移动 / 重命名文档后全仓搜旧路径替换
    （旧的 `docs/X.md` 平铺路径一律失效）。
11. **索引同步**。新增 / 重命名 / 归档 / 改状态时，三处必须一起改——
    `docs/README.md`（分类总索引 + 状态）、AGENTS §10（速查）、文档自身横幅。
    三处不一致 = 过期文档。
