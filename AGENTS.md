# Loom — 项目定位与开发约定

> 本页是 Agent 速查页：**只记"现在必须照做的是什么"，读完能动手**。
> "为什么 / 排查过程 / 历史记录"一律在 `docs/`（分工见 §11）。
> 完整文档索引以 [`docs/README.md`](docs/README.md) 为准；踩坑详录在
> `docs/06-工程与基础设施/技术难点与踩坑记录.md`。

---

## 1. 项目定位与三条理念

**Loom = 一个"会动手帮你整理知识"的对话式智库**：AI 不只是问答工具，而是**文档的作者与维护者**。

三条产品理念（任何新功能都要过这三关，详解见 `docs/00-总览与理念/智库理念与LLM-Wiki融合.md`）：

1. **对话即创作**——用户不点按钮不填表单，把话说出来，AI 交付一份结构化产物
   （文档 / 主题页 / 提案），而不是一段聊完就散的答案。
2. **文档反哺对话**——文档不是终点，是下一次对话的上下文来源。写得越准，下轮 AI 越准。
   所以文档状态、权限、可见性必须对 AI 与人是同一份事实。
3. **AI 在后台打工**——整理、归档、体检、编译由 Agent 任务异步做，用户只签收不操作。
   **AI 永不直接改定稿文档，只产出提案**（Agent 红线，见 `docs/05-对话与Agent/Agent编排方案.md`）。
   例外一是可逆元数据（标签追加 / 移动目录）：`AgentPrefs.autoApplyLowRisk` 开启时由任务工具
   直接落库（L0，提案简化方案 §3）；例外二是内置任务的固定报告本体（`daily_brief`→`brief`、
   `lint_audit`→`analysis`）：`AgentPrefs.autoFileReports` 开启时直接落成新正式文档（批 3）。
   其余正文变更永远逐条签收。

当前阶段：**单人自托管底座 + 对话/文档/主题页三入口**。登录与数据隔离已上线，团队协作 ACL 已落地。

---

## 2. 三十秒版本

### 是什么

Next.js App Router 单体。三块核心：

- **块渲染**：AI 回复里的围栏 → 增量解析 → 各类型 React 块（图表 / 画布 / 表格 / 表单 / 3D 场景）。
- **扩展注册表**：内置和用户扩展同一套注册机制，`register*` + import 编排，后写者胜。
- **对话缓存**：消息走 TanStack Query（SSR 预取 → 客户端命中 → IndexedDB 兜底），不走 RSC props。

### 怎么跑

```bash
pnpm install && pnpm dev       # 自动连库（读 .env 的 DATABASE_URL），打不开先检查数据库
pnpm build                     # 生产构建
pnpm verify                    # 跑 verify/ 下的 *.test.ts（Vitest，改逻辑必须跑）
```

改首页文案：`src/content/landing.ts`。改主题色：`src/lib/theme/tokens.ts`。

### 怎么改（最常做的四件事）

| 想加什么 | 怎么做 | 别踩的坑 |
| --- | --- | --- |
| 新块类型 | `src/extensions/blocks/<name>.tsx` 定义 spec → 在 `src/extensions/index.ts` import | 必须给 `example` + `description`；**不要碰** `blocks-schema` / `blocks-parser` / `BlockScheduler`，它们是通用管线 |
| 新 LLM 供应商 | `src/extensions/providers/<name>.ts` 实现 Provider → 在 index.ts import | 设置页自动出现；只要文件被 import 一次即可 |
| 新文档能力 | `src/lib/documents/*` + `/api/documents` + `/docs` 页面 | 看 §5.4 的硬规矩（原文、去重、乐观锁） |
| 新 AI 工具 | `src/extensions/tools/<name>.ts` → 在 index.ts import | 当前 `tools` 仅作占位，评估后再加 |
| 新摄入格式（PDF / Office…） | `src/lib/inbox/parsers.ts` 的 `INGEST_PARSERS` 加一项（扩展名 + MIME + 懒加载解析） | 入口只鉴权与幂等，格式判断全在注册表；重依赖必须按格式动态 import |
| 用户自定义任务模板 | `data/agent-tasks/*.json`（`$LOOM_DATA_DIR` 下的 `agent-tasks/`），字段见 `src/lib/agent/user-tasks.ts` | 模板一律派生 `custom`（只读 + 提案），**不开放工具配置**；作用域在工具层硬过滤，坏文件只留痕不生效 |
| 订阅源同步（RSS / Atom） | `src/lib/inbox/rss.ts`（解析）+ `subscriptions.ts`（增量同步），入口 `/settings/subscriptions` | 只写 Inbox 草稿、去重靠条目 `sourceUrl` 幂等键；调度挂在 agent worker 低频旁路（10 分钟看一次，单订阅 15 分钟节流），别新起常驻循环 |

### 加了文件怎么生效

`src/extensions/**` 下的文件**必须在 `src/extensions/index.ts` 里 import 一次**，否则加载器看不到。
扩展代码只 `import { … } from "@/lib/extensions"`，**不要 import 任何 `loader.ts`**。

### 两类脚本，别写混

| 脚本类型 | 位置 | 怎么跑 |
| --- | --- | --- |
| 单文件冒烟 / 临时 probe | `scripts/*.ts` | `pnpm tsx scripts/xxx.ts` |
| 真实源码级回归测试 | `verify/*.test.ts` | `pnpm verify` 或 `pnpm verify -- 片段` |

---

## 3. 技术栈与常用命令

### 3.1 技术栈

| 层 | 选型 | 备注 |
| --- | --- | --- |
| 框架 | Next.js 15（App Router）+ React 19 + TS strict | dev/build 均开 turbopack |
| 数据库 | PostgreSQL 18 + Prisma | 不再依赖 SQLite；模型见 `prisma/schema.prisma` |
| LLM | 自研 Provider 接口 + OpenAI 兼容工厂 + SSE | `src/lib/llm/`，各家适配作为扩展示例 |
| 认证 | better-auth（邮箱魔法链接，v1） | 登录态只在服务端校验 |
| 样式 | Tailwind + `tokens.ts` | 颜色唯一来源见 §6 |
| 缓存 | TanStack Query 5 + IndexedDB 持久化 | 服务端 per-request（§5.5） |
| 3D | Three.js + @react-three/fiber + drei | `scene3d` 围栏 → `<Scene3DBlock>` |
| 结构化输出 | Zod schema 三用（校验 / 表单 / 示例） | §5.1 |

依赖选型与"优先用开源库"的评估标准见 `docs/06-工程与基础设施/依赖清单与引入标准.md`。

### 3.2 命令速查

```bash
# 日常
pnpm dev / build / start
pnpm typecheck                 # tsc --noEmit
pnpm verify                    # 全量回归（改逻辑后必跑）
pnpm verify -- 片段            # 只跑匹配的 verify 文件

# 数据库（DATABASE_URL 放 .env，不是 .env.local —— Prisma CLI 不读后者）
pnpm db:up / db:down           # 启动 / 停止本机 PostgreSQL（需管理员）
pnpm db:generate               # Prisma Client 变空壳时先跑这个（见 §8）
pnpm db:studio                 # 看数据
pnpm db:push / db:migrate      # 本地同步 schema（生产禁 push，先备份）

# 验证与探测
pnpm demo                      # 临时公网演示（cloudflared 隧道，见 scripts/demo.ps1）
pnpm env:check -- .env         # .env 格式 + 生产必需项检查（不吐值，见部署规范化 §4.10）
pnpm deploy:local deploy       # 本机一键发布当前 HEAD（status / logs / rollback [id]；见 ECS 运维记录 §5）
pnpm agent:smoke / agent:a1..a4  # Agent 各阶段冒烟
pnpm agent:worker --once / agent:worker:watch  # 单轮跑一条 / 迭代 agent 代码时 watch 自动重载（见 §3.3）
pnpm mcp:server / mcp:smoke    # MCP 出口与端到端验证
pnpm wiki:lint                 # Wiki 体检；wiki:links-backfill / wiki:index-rebuild 为一次性修复脚本
pnpm db:relocalize-clip-images # 存量剪藏正文里的外链图回填为站内附件（默认 dry-run，--apply 落库）
pnpm db:migrate-message-images # 存量对话贴图从 Message.attachments 的 base64 外置为附件（默认 dry-run，--apply + --backup）
pnpm db:audit-attachments     # 附件巡检：无主/缺失/大小/哈希/缺尺寸（默认 dry-run，--apply 只删过期无主文件）
pnpm db:backfill-attachment-hash # 存量附件回填 sha256（默认 dry-run，--apply 落库）
pnpm ctx:check / probe:semantics / probe:vector / probe:sse  # 上下文与链路自检
pnpm eval:retrieval            # 检索评测（黄金集 recall@K / MRR / 空结果率，改检索前后必跑）
pnpm eval:topics               # 主题评测（判重 / 簇覆盖 / 合并四节黄金用例，改主题判重或合并前后必跑）
pnpm log:emit-stats <日志>     # 组件块成功率汇总（§5.9）
# 开发期检索 / 编译 trace：浏览器打开 /dev/trace（生产默认 404，LOOM_TRACE=1 临时开）
UPDATE_GOLDEN=1 pnpm verify -- agent-golden  # 更新 Agent 确定性产物快照（体检/简报/聚类/大纲）
```

### 3.3 环境要点

- `DATABASE_URL` 放 `.env`；放错的表现是 `db:migrate` 报"环境变量找不到"而 `pnpm dev` 正常。
- 本机安全删除守卫会拦 `pnpm add` 的 `node_modules` 替换 → 失败先跑 `pnpm db:generate` 恢复 Prisma 客户端（§8）。
- 后台任务：`pnpm dev` 默认内嵌启动 worker；改 Agent 本地联调单轮用 `pnpm agent:worker --once`。**迭代 `src/lib/agent/**` 时内嵌 worker 不参与 HMR**，请用 `LOOM_AGENT_INLINE=0 pnpm dev` + `pnpm agent:worker:watch`（tsx watch 改码自动重载），否则会出现「新加的 kind 报 `kind_not_implemented`」（见 §8）。
- 同进程并发：`LOOM_AGENT_CONCURRENCY`（默认 1，上限 4）。调大后多个协程共享 `busyOwners`（同 owner 仍串行），抢占用统一 SQL `FOR UPDATE SKIP LOCKED`，不再有 `LOOM_AGENT_SKIP_LOCKED` 开关。

---

## 4. 目录约定

```
src/
├── app/
│   ├── page.tsx                 首页（文案只在 content/landing.ts）
│   ├── c/[conversationId]/      对话主页（/c/new 新建）——产品主入口
│   ├── docs/                    文档（目录树 + 标签 + 分页 + 可写阅读页；graph 图谱）
│   ├── tasks/                   任务台：待签收提案 + 任务进度，RSC 直读库
│   ├── p/[shareId]/             公开分享（读快照；历史工件快照仍兼容渲染）
│   ├── login/                   邮箱魔法链接登录（better-auth）
│   ├── settings/                设置（账号/外观/块偏好/扩展）
│   └── api/                     chat / conversations / documents / folders / shares / extensions / auth / agent …
├── content/landing.ts           首页全部文案
├── components/
│   ├── layout/                  AppShell / Rail / CommandPalette（⌘K）
│   ├── brand/                   LogoMark / ShuttleMark / ThreadDivider / WarpBackdrop
│   ├── ui/                      Radix + cmdk + sonner 原语包装，样式只吃 tokens
│   ├── chat/                    ChatPanel / MessageList / ChatBlock / BlockActions
│   ├── render/                  BlockScheduler + 块渲染器 + BlockEditPanel（Zod 表单）
│   ├── docs/                    DocEditor / DocHistory / DocShare / FolderTree / DocList …
│   ├── tasks/                   TaskComposer / ProposalReview / SuggestionBar …
│   ├── wiki/                    WikiGraph（2D/3D）
│   └── providers/               QueryProvider
├── lib/
│   ├── query-client.ts          QueryClient 工厂（服务端 per-request）+ CACHE_BUSTER
│   ├── extensions/              注册表核心：registry / loader / builtins / types
│   ├── llm/                     Provider 接口 + SSE + 适配 + 工厂
│   ├── chat/                    blocks-schema / blocks-parser / system-prompt / block-catalog …
│   ├── agent/                   Agent 任务：types / definitions（任务定义注册表）/
│   │                            task-machine（状态迁移唯一入口）/ queue / runner（run-* 拆分）/
│   │                            tools/（读面与提案分域）/ proposals（proposal-defs 表驱动）/ review /
│   │                            task-status（任务状态唯一来源）/ proposal-status（提案状态唯一来源）
│   ├── documents/               taxonomy（文档分类唯一来源）/ read（阅读口径）/ brief（简报判定）/
│   │                            list（列表读模型）/ compose / serialize / folders / revisions / access（可见性闸）
│   ├── retrieval/               检索链唯一入口（index）：query（归一）/ recall（词法+向量+RRF）/ fuse /
│   │                            limits（取数上限唯一来源）/ vector-store（pgvector + 进程内降级）/
│   │                            pack（三级注入）/ pack-render（预算裁剪，纯函数）
│   ├── wiki/                    主题页 / 索引页 / clustering（标签聚类与覆盖）/ membership-signal（写后归属端口）/ limits（取数上限唯一来源）
│   ├── today/                   应用层读模型（Wiki 首页 / 今日上下文；允许组合 agent）
│   ├── mcp/                     MCP 只读工具层（复用现有 lib）
│   ├── observability.ts         结构化事件日志门面（logEvent / logEventOnce / installSink）
│   ├── search/tokenize.ts       全项目唯一分词：中文词 + bigram
│   ├── theme/tokens.ts          全项目颜色唯一来源
│   └── db.ts / db-mappers.ts    Prisma 单例 / 行↔应用层映射
├── extensions/                  用户扩展点（唯一该放扩展的地方）
│   ├── blocks/ providers/ themes/ tools/ packs/
│   └── index.ts                 新增扩展文件后在这里加一行 import
└── instrumentation.ts           启动时预加载注册表

ops/                             服务器侧工程物（部署规范化 §4.2）：bootstrap.sh / deploy（release、smoke）/ backup / systemd / nginx / compose 模板
```

**放东西的地方**：新块 → `extensions/blocks/`；新供应商 → `extensions/providers/`；
新工具 → `extensions/tools/`；同进同退的一组扩展 → `extensions/packs/`。

---

## 5. 核心概念速查

> 每节只留"现在必须照做的结论"。机制详解、实测数据与取舍理由在各 docs 里。

### 5.1 块协议

AI 在回复里写围栏，客户端增量解析成块。10 种 kind 见 `src/lib/chat/builtin-blocks.ts`
（`artifact` 已随工件线退役，2026-12-03）。三条铁律：

- 一个 Zod schema 三用（校验渲染 / 派生表单 / 生成示例），**新增块必须给 `example`**。
- 块 id 流式过程中必须稳定——`React.memo` 的前提。
- 解析失败不抛错，退化成源码文本。

详见 `docs/01-渲染与块管线/项目运作机制与块渲染管线.md`。

### 5.2 扩展注册表

注册顺序在 `loader.ts` 的 import 列表里编排（reset → builtins → @/extensions，后写者胜）。
扩展包门禁在加载期：缺能力 / `LOOM_DISABLE_PACKS` / register 抛错 → 不激活并留原因。
**barrel 只导出无副作用的 types/registry，否则成环**（§8）。

### 5.3 数据怎么流

```
输入 → POST /api/chat → Provider.streamChat（NDJSON）
     → 工具循环（emit_* → 服务端执行 → 块写回同一条流）
     → use-chat-stream 逐帧消费 → blocks-parser → BlockScheduler → 渲染器
     → use-conversation-sync 按 id 幂等回写
```

对话→文档沉淀：「存为文档」→ `compose.ts` → `POST /api/documents` → `/docs/<id>`。
历史消息不在这条链上：走 SSR 预取 + Query（§5.5）。

### 5.4 文档（工件线已退役）

文档 = 会话定稿出的稿子，`content`（markdown 原文）是唯一事实源，`blocks` 是派生索引。
硬规矩：

1. **定稿即断开**：源消息后续编辑/删除不影响文档。
2. **原文原样搬，不清洗**；带提问要转义围栏（`compose.ts` 的 `escapeFences()`）。
3. **草稿（inbox）每会话最多一份**，按 messageId 去重、**按时间序合并**：
   `mergeConversationSections()` 快路径追加 / 逐字校验重排 / 不匹配降级追加（`doc.merge.reorder_fallback`）。
4. **`PATCH` 带 `baseUpdatedAt`**，不一致回 409；客户端保存成功后必须更新 base。
5. **派生数据在写入点一起算**（blocks / searchText 随 content 更新）。
6. 文档页包 `BlockContextProvider`（`canPatch: true, canAsk: false`）；分享页不包。
7. 写路径按"改什么"选：块内文字 → `patchBlockContent`；增删移块 → `serialize.ts`；整篇 → 源码模式。
8. **标签只有一个事实源**：`Document.tags` 是有效标签（人工 ∪ AI 自动采用），`aiTags` 只是建议快照、
   `tagRejected` 是拒绝名单；归一 / 去重 / 上限 / 自动采用只认 `documents/tags.ts`，
   消费端不得再写 `tags ∪ aiTags`。

检索切词只认 `lib/search/tokenize.ts`；SQL 的 `'simple'::regconfig` 必须与 `prisma/sql/doc-search-index.sql` 逐字一致。
详见 `docs/03-文档系统与协作/文档系统方案.md` / `文档写路径实施说明.md` / `文档系统P2方案.md`。

9. **画像（`docKind=profile`）是普通文档，但不是知识素材**：人改即冻结、Agent 只读（改动走提案）、
   不参与团队共享（注入只读本人）、`NON_SOURCE_DOC_KINDS` 已把它排除在编译素材 / 主题来源之外；
   对话注入只走 `documents/profile-render.ts`（预算 1200 字符，`LOOM_PROFILE_INJECT=0` 可关）。

10. **被并主题页是重定向，不是删除**：`Document.mergedIntoDocId` 非空 = 已并入目标页（正文 / 版本 /
    评论 / 双链全保留）。列表、检索 SQL、向量、来源、导航、候选、`wiki_upsert` 同名命中统一用
    `documents/taxonomy.ts` 的 `mergedDocWhere()` 排除（不许在调用点自写字面量）；读页跳目标页，
    `PATCH` / `DELETE` 对被并页返回 409。合并与撤销只走 `wiki/merge-topics.ts`（人工执行 + 审计 +
    合并前版本快照），Agent 只产体检问题与提示（方案见 `docs/04-知识区与Wiki/主题页重复编译防护与合并方案.md`）。

11. **定稿贴图外置、正文语义不变**：`/api/documents` 四条写入路径在文档行建立后统一调
    `documents/image-externalize.ts`，把 markdown 里的 `data:image/...;base64` 搬成附件并改写为
    `/api/attachments/<id>`（单张失败保留原图）。派生列（blocks / searchText / 向量）都先过
    `stripInlineImages`，它现在同时剥离附件 URL，所以外置前后派生结果等价、**不要重算**；
    历史版本不回写。存量走 `pnpm db:externalize-inline-images`（默认 dry-run）。

### 5.5 对话缓存（TanStack Query）

| 场景 | 走哪条路 |
| --- | --- |
| 首屏 / 刷新 | 服务端预取 → dehydrate → 客户端首帧命中 |
| 切换对话 | 命中内存缓存（staleTime 5min），不发请求 |
| 断网切换 | IndexedDB 兜底（持久化管"断网能看"，不是"刷新更快"） |

三条硬规矩见 §7.2 第 7–9 条。完整方案见 `docs/05-对话与Agent/对话缓存方案.md`。

### 5.6 `key` 的范围要收到最小

只有 `useChatStream` 的消息状态需要按对话重挂，三层结构里 `key` 只加在最内层 `ChatStream`。
两条教训：重挂部分产生的值用 `onMetaChange` 上报给不重挂的外层；**会被重挂的组件不要自己 fetch，走缓存**（§8）。

### 5.8 按需注入（提示词 / 工具）

提示词按本轮输入裁剪，工具全量注入。三道闸门，越早越硬：

| 层 | 位置 | 判据 |
| --- | --- | --- |
| L0 加载期 | `registerPack` | 缺能力 / 禁用 / 抛错 → 不进注册表 |
| L1 模型/网关 | `/api/chat` | `supportsTools`；网关不认 tools 去掉重试一次并记住结论（`tool-gate.ts`） |
| L2 本轮输入 | `buildChatSystemPrompt(userText)` | `INTENT_RULES` ∪ BM25 词法检索 + 签名上限 6 |

不许改回去的三点：第八节（整页提案）只有命中 `PAGE_INTENT` 才注入；props 签名分两级（预取命中才给，没命中不许凭名字猜）；
围栏示例保底留 `table`+`chart`，命中 component 必给完整示例。
详见 `docs/01-渲染与块管线/按需注入-提示词与工具.md`、`组件签名获取策略.md`。

### 5.9 可观测性（静默失效的唯一抓手）

所有静默路径打事件：`src/lib/observability.ts`，一行一条 JSON，`grep "[loom]"` 可读。
事件语义稳定（`chat.tools` / `tool.call` / `component.describe` / `component.emit` / `block.degraded` /
`prompt.picks` / `retrieval.rerank` / `mcp.*` / `wiki.clip` / `wiki.issue.sync|status|auto_fix` / `inbox.parse` /
`inbox.subscription` / `chat.profile` / `agent.user_task` / `gallery.thumb` / `gallery.caption` / `doc.images`），
改名要连 `verify/observability.test.ts` 一起改。

四条硬规矩：只记结构与原因不记内容；服务端常开、客户端仅开发模式；流式反复解析用 `logEventOnce`；
换日志后端只改 sink。详见 `docs/06-工程与基础设施/可观测性方案.md`。

---

## 6. 主题色与样式约定

**唯一来源：`src/lib/theme/tokens.ts`。** 不要在任何其它地方写颜色字面量（含 globals.css、内联 style、SVG 属性）。

| 场景 | 用什么 |
| --- | --- |
| 按钮底 / 聚焦环 | `--primary`；渐变 / 光晕 / 织线用 `--brand`（不承载正文）；Logo 固定 `--logo`（玄墨，不随色板） |
| 装饰位置（卡片底 / 徽章 / 图表系列） | 中性灰阶或 `--chart-1..5`，禁止品牌色 |
| 图表 / 画布 | `--chart-1..5` / `--chart-grid` / `--chart-axis`，必须变量、两套模式不同 |
| 知识图谱（WikiGraph） | `--graph-canvas` / `--graph-node-*` / `--graph-edge-*` / `--graph-label`（专用一套，两套模式每档对画布底 ≥ 2.5:1，守卫 `verify/wiki-graph-legend.test.ts`） |
| 外观预设换色板 | 按显式名单旋转（`LIGHT_ROTATE_VARS` / `DARK_ROTATE_VARS`），不要写回色相区间推断 |
| 默认外观色板 | 无偏好默认玄墨（`DEFAULT_PALETTE_ID`）；赭金是恒等基表色板（`BASE_PALETTE_ID`，`appearanceCss` = null 走默认表） |
| 字号 / 圆角 | `text-3xs`(10) / `text-2xs`(11) / `text-xs`(12) / `text-sm`(14)；圆角 `md` / `xl` / `2xl` / `full` |

硬规矩：改色只改 `tokens.ts`；SVG 用内联 style 引用变量、回退写 HSL 分量；
**新代码禁用 `text-[Npx]` 与 `rounded-[…]`**（`verify/theme-tokens.test.ts` 全库扫描把守）。
详见 `docs/06-工程与基础设施/主题色与明暗模式.md`。

### 6.1 布局与信息架构规范（知识视图）

适用于 `/docs`、`/docs/wiki`、`/docs/[id]` 及所有"列表 + 详情"页。四条硬规矩：

1. **三栏优先，不铺单列长龙**：宽屏 = 左导航 + 中主内容网格 + 右信息栏；禁止每个对象独占一整行。
2. **一屏一问，首屏不堆档案**：未归档 / 全量清单默认折叠或第二屏；空状态收缩成提示带。
3. **同一信息只出现一次**：新增区块前先问"这是不是已有信息的第二次展示"。
4. **渐进披露**：摘要 ≤2 行、标签 ≤3 个；hover 浮层只能是增强，触屏/键盘必须可达。

动效只做入场错峰 / hover 抬升 / 折叠展开，支持 `prefers-reduced-motion`；禁止自动轮播与持续装饰动画；
不造假视觉（无图不放图、禁 emoji 图标与图片占位）。
完整线框与自检清单见 `docs/04-知识区与Wiki/知识视图布局优化方案.md`。

---

## 7. 硬规矩与开发行为铁律

### 7.1 开发行为铁律（B1–B7，动手前先过这七条）

> 目的：防止"硬增技术忽视业务、重复造轮子、一味堆积增量功能"。
> 与技术硬规矩（7.2）同级强制；违反任何一条都应在评审中被拦下。

- **B1 业务先于技术**。动代码前先用一句话写清"这次改动服务哪个业务目标"。
  没有业务目标的技术改进（换库 / 重构 / 加抽象层）先提出来讨论，不直接做。
- **B2 复用先于新建**。写新函数 / 组件 / 模块前，必须先 grep 现有实现 + 查 `package.json` 已有依赖
  （速查：`docs/06-工程与基础设施/依赖清单与引入标准.md`）。同类能力已存在时扩展它，不并列再写一份。
- **B3 优先用成熟开源库替代手写**。需要新能力（解析 / 校验 / 日期 / diff / 队列…）时先评估开源库
  （维护活跃、下载量、体积、许可）。手写仅限三种情况：开源方案不满足 / 引入成本高于收益 /
  有安全或许可风险，**并必须在提交信息说明理由**。引入新依赖按依赖清单文档登记。
- **B4 增量功能克制**。新功能先答三问：①现有功能能否覆盖？②不做会怎样？③是真需求还是"顺便加的"？
  过不了就不做；不为"可能以后有用"预埋扩展点（YAGNI）。
- **B5 发现重复当批收敛**。看到第二份相同逻辑，本批次抽成共享，不许"先复制一份以后再说"。
- **B6 改行为必须三同步**：代码 + 对应 docs + 守卫测试一起改；涉及本页约定的同时改 AGENTS。
  文档过期比没有更糟——它会被当成对的。
- **B7 按业务复杂度建立领域模型**。业务相关开发先识别核心实体 / 值对象 / 聚合及业务不变量，
  把状态流转、权限判定、跨实体一致性等规则收敛到 `src/lib/<domain>/*`，由 API / UI 调用，
  不在路由、组件或 SQL 中各写一套。简单 CRUD 不必强套 DDD 分层；复杂流程再引入领域服务 / 状态机，
  模型、数据库约束与测试必须表达同一口径。

### 7.2 技术硬规矩

1. **扩展只从 `@/lib/extensions` 导入**；新增扩展文件后在 `src/extensions/index.ts` 加一行 import。
2. **新增块必须给 `example` 与 `description`**，example 必须过自己的 schema；
   `description` 写"什么时候用它"，不写"它是什么"（§5.8）。
3. **颜色只在 `tokens.ts` 改**（§6）；块的 schema 是唯一事实来源，表单字段用 `zodToFields` 派生。
4. **流式渲染改动要验证增量解析**（`verify/blocks-parser-incremental.ts`）：块 id 跨帧稳定。
5. **工件线已退役，不要复活**：`/workspace`、`/projects`、`artifact` 块与「转工件」入口不加回来。
6. **首页文案只在 `src/content/landing.ts` 改**；数量从 `registryStats()` 实时读，别写死。
7. **服务端 QueryClient 必须每次请求新建**（`makeQueryClient()`），绝不用模块级单例。
8. **改了缓存数据结构就改 `CACHE_BUSTER`**；挂载时初始化一次的状态（对话消息）必须 `setQueryData`
   写最新值，列表可 invalidate，删除一律 `removeQueries`。
9. **取数函数有两份**（客户端 fetch / 服务端查库），改消息结构时两处一起改。
10. **提交前**：`npx tsc --noEmit` + `pnpm verify`（或 `pnpm verify -- 名字` 只跑相关的）；
    涉及扩展加载的还要真起一次服务。新增扩展 / 块 / 页面时才需要完整构建。
11. **改 `system-prompt.ts` / `block-examples.ts` / `block-catalog.ts` 后必跑**
    `npx vitest run verify/prompt-engineering.test.ts`；改提示词手写示例时顺手加断言锁住它。
12. **新增"会静默失败的路径"必须打事件**（§5.9），只记结构与原因；
    改完跑 `npx vitest run verify/observability.test.ts`。
13. **知识视图动版面前先过布局规范（§6.1）**，改完按四条硬规矩与自检清单走一遍。
14. **业务概念先落领域模块，不在调用点各写一份**：文档分类 / 正式性 / 简报 / 可见性 /
    任务状态 / 提案状态 / 指标，必须先有 `src/lib/<domain>/*` 的唯一来源。同一概念需要 SQL 与内存
    两种形态时，由同一组常量派生，并加等价性测试（参考 `documents/taxonomy.ts`）。
15. **页面与组件不得自拼业务口径**：统计、状态分组、来源可见性只能消费共享读模型或派生函数；
    已有读模型的领域数据不允许页面再直接 `prisma` 查一遍。
16. **枚举映射必须穷尽**：状态 / 类型映射用 `Record<Union, …>`，新增枚举值必须编译报错；
    禁止 `Record<string, …>` 兜底状态表（未知值只允许集中一处降级并记录日志）。
17. **`take` 不是业务全集**：列表上限只能返回 `truncated/hasMore` 并在 UI 诚实标注；
    不得用固定 `take` 的结果参与计数、查重、覆盖判定或活跃任务判断。
18. **遇到第二份重复逻辑，先抽取再继续**（= B5）；发现旧架构不合理时，先在本批次提出并修正，再叠加新功能。
19. **接收者只共编标题/正文**：`PATCH` 字段按 `PATCH_FIELD_SCOPE`（`documents/access.ts`）分流——
    `edit` 档只放 `title/content`；`pinned/inbox/folderId/tags/summary/docKind` 仅 owner（422 + 事件）。
    `docKind` 双白名单（`MANUAL_DOC_KINDS` / `AGENT_WRITABLE_DOC_KINDS`），`index` 只归索引生成器。
20. **依赖方向单向**：agent 单向依赖 documents / wiki / context / mcp；这些模块与 `/docs` 页面不得
    import `@/lib/agent/*`（写路径发 `wiki/membership-signal` 端口事件，应用装配放 `lib/today/*`；
    守卫 `verify/agent-boundaries.test.ts`）。`lib/wiki` 等领域内的 Agent 元数据不复制第二份。
21. **任务/提案状态迁移只走唯一入口**：任务状态变更一律 `agent/task-machine.ts` 的
    `transitionTask(s)` / `settleReviewedTask` / `markTaskSuperseded`（条件更新 + 终态写 finishedAt +
    时间线），路由与库函数不得再手写 `prisma.agentTask.updateMany({ status })`；提案类型的
    label / risk / requiresTargetDoc / schema / 摘要只在 `agent/proposal-defs.ts` 登记。
    守卫 `verify/agent-batch2.test.ts`。
22. **取消是协作式、抢占是原子的**：取消 running 任务只写 `cancelRequestedAt`，由 runner 在
    启动与每步前检查后自行退场（已产提案保留）；不得在路由里硬改 running 状态。抢占统一走
    `claimNextQueuedTask`（`FOR UPDATE SKIP LOCKED` + 忙集），不要再加第二套抢占路径。
    去重口径见 `DEDUPE_TASK_STATUSES`（含 awaiting_review），与迁移里的部分唯一索引同源。
    守卫 `verify/agent-batch3.test.ts`。
23. **体检问题状态只走 `wiki/issues.ts`**：`WikiIssue` 的 `open / ignored / resolved / superseded`
    只能由 `syncWikiIssues`（体检同步）或 `setWikiIssueStatus`（人显式操作，`ignored` 必须写原因）
    迁移；分档唯一来源 `issues-pure.ts`（L0 只碰可逆元数据：孤立归位 / 索引页重建，
    正文永远走 L1 提案）。守卫 `verify/wiki-issue-lifecycle.test.ts`。

---

## 8. 踩坑速查（症状 → 规则）

> 排查过程与根因详录：`docs/06-工程与基础设施/技术难点与踩坑记录.md`（§11 为 AGENTS 迁移部分）。

| 症状 | 规则 |
| --- | --- |
| 体检报告看完就忘、同一问题每周重复出现 | 问题有生命周期：`WikiIssue` 按签名去重，`/docs/wiki/issues` 可忽略（写原因）/ 已处理；L0 只碰可逆元数据（§7.2-23） |
| 文档体检里又冒出旧称字样 | 展示名统一叫「孤立文档」，唯一来源 `lint.ts` 的 `LINT_ISSUE_KIND_LABELS`（报告 / 问题页 / CLI 全消费它）；旧词在 src/scripts/docs/verify 里被 `wiki-lint.test.ts` 的术语守卫拦下（白名单只有已应用迁移与检索评测语料） |
| 扩展 `registerPack === undefined` | barrel 只导出无副作用 types/registry；框架内部用 `loader`，扩展作者用 `@/lib/extensions`（守卫 `verify/packs.ts`） |
| 重发 / 刷新出重复消息或丢块 | 消息同步按 id upsert，必须幂等 |
| 网关收到 `tools` 直接 400 | 启动阶段去掉工具重试一次并记住结论，不只靠 `supportsTools` 猜 |
| 工具循环跑到中途报 HTTP 400「reasoning_content in the thinking mode must be passed back」 | 思考模式（DeepSeek）下请求**以 assistant 结尾**且它没带思维链就 400（有过工具调用的轮次更严格）：适配层 `delta.reasoning_content` → `StreamChunk.reasoning` → `ChatMessage.reasoning` → 上游同名回传；`/api/chat` 与 `agent/run-loop` 的**每一处** assistant 追加（含只说话不调工具的空转轮）都要回填（守卫 `verify/provider-reasoning.test.ts`，真实复现 `scripts/probe-reasoning-last-assistant.ts`） |
| 按名单排序时某元素排到第一 | `indexOf` 返回 -1 要先处理 |
| `db:migrate` 报环境变量找不到但 dev 正常 | `DATABASE_URL` 放 `.env` 不放 `.env.local` |
| 删页面后 tsc 报"找不到模块" | `.next/types` 残留：`Remove-Item -Recurse .next` 后重新 build |
| 保存成功但切走再切回看到旧内容 | 挂载时初始化的状态保存后必须 `setQueryData` 直写（§7.2-8） |
| `prefetchQuery` / `fetchQuery` 画删除线 | 5.105.0 已弃用，换 `queryClient.query(options)`；tsc 只警告不报错 |
| 只在切换/导航时 loading、刷新反而正常 | 被 `key` 重挂的组件在自己 fetch——改走 `useQuery`（§5.6） |
| `PrismaClient<…, never, …>` 上不存在属性 | 生成物丢了：`pnpm db:generate`，不要改业务代码；dev/build 已有 `ensure-prisma` 自检 |
| `db:generate` 报 `EPERM: rename … query_engine-windows.dll.node` | Windows 文件锁：在跑的 `pnpm mcp:server` / dev 进程加载了引擎 DLL，停掉它再生成（MCP 可随后重启；非交互终端用 `prisma migrate deploy` 代 `migrate dev`） |
| 新增 agent kind 后任务报 `kind_not_implemented` | 内嵌 worker（instrumentation 启动）不参与 HMR：改 `src/lib/agent/**` 后重启 dev，或 `LOOM_AGENT_INLINE=0 pnpm dev` + `pnpm agent:worker:watch`；详录踩坑文档 §12 |
| 任务刚跑完、提案还没签收就变成「已过期」 | `awaiting_review` 不是终态，状态机不写 `finishedAt`；而待签收保留期以 `finishedAt` 为起点、缺失视为超期脏行 → 巡检（worker 重启即时 / 每 6 小时）把任务置 `expired` 并连 `pending` 提案一起标 `stale`。产出时刻必须由 `finishAgentTask` 显式落库，守卫 `verify/reconcile-tasks.test.ts` |
| 左栏空间选择器只剩「全部主题」/ 旧 `?space=` 链接失效 | 空间已退役（2026-12-14）：分区 = 索引树**根节点子树**，切区用 `?idx=<根索引 id>`，分类只做分区内筛选；口径只在 `src/lib/wiki/navigation.ts`，不复活 Space/space API（详见 `docs/04-知识区与Wiki/索引即分区方案.md`） |
| 新对话首轮回答完突然闪回空对话、侧栏多出新对话 | Next 15 会同步 `replaceState` 进 `usePathname()`：`/c/new → /c/<id>` 后任何 `key={pathname}` 都会重挂 ChatPanel；`PageTransition` 用 `pageTransitionKey` 把 `/c/*` 归一（守卫 `verify/chat-new-conversation-remount.test.ts`） |
| 从首页 / 「生成主题」带 `?q=` 进新对话，冒出两条一样的提问 | 自动发送首条消息的挂载 effect 必须用 ref 幂等守卫：dev 的 StrictMode 会双跑挂载 effect，两次都读到初始闭包（`isStreaming=false`、`messages=[]`），state 判断拦不住同 tick 重复调用（`ChatPanel` 的 `initialPromptSent`，守卫同上） |
| 公网只配了 qwen，Auto 却报「[deepseek] 未配置 API Key」 | Auto 的落点**不许在客户端写死**：服务端 `/c/new` 与 `/c/[id]` 调 `resolveDefaultChatModel()`（第一个配好 Key 的供应商的第一个模型，与 `oneshot.resolveDefaultModel` 同口径），作为 `fallbackModel` 传给 ChatPanel；目录未到也落在可用模型上（`lib/chat/model-option.server.ts`，守卫 `verify/model-option.test.ts`） |
| 生成出错后气泡永远停在「正在思考… 已等待 Ns」 | 等待态判据是 `!done && !content`，而错误帧 / 断流都不写 done：`useChatStream` 的 `finally` 必须调 `finalizeAssistantMessage`（有正文 → done；一个字都没有 → 整条移除），`/api/chat` 的错误帧后补 done 帧、并有首帧 60s / 空闲 120s 看门狗（`chat.watchdog` 事件，守卫 `verify/chat-stream-finalize.test.ts`） |
| 剪藏只拿到站点介绍 / 页脚短文本 | Next.js 流式 SSR 把正文包在 `<div hidden id="S:N">` 里（`$RC` 脚本才移除 hidden），Readability 会整块删掉；剪藏先放行被点名的壳再提取，过弱则回退 `<article>/<main>` → JSON-LD，相对 URL 要绝对化（`src/lib/wiki/clip.ts`，守卫 `verify/wiki-clip.test.ts`） |
| 对话贴图让消息行几 MB、数据库备份只涨不消 | 贴图在落库时外置为附件（`persistMessageImages`，`POST /api/conversations/[id]/messages`），DB 只留附件引用；`/api/chat` 入口用 `resolveChatMessageImages` 还原 dataUrl；正文渲染只在渲染层补 `?w=`，禁止写回 `Document.content`（方案 §3.3 / §3.4） |
| 老剪藏文档里的图变成文件名 / 破图 | 图片本地化 2026-12-22 才上线，此前的正文是源站外链；签名 CDN（byteimg 等）过期后 403、CORP/防盗链也会拦。先跑 `pnpm db:relocalize-clip-images`（默认 dry-run）能救的救回；仍失败的只能删除后按原链接重剪（剪藏按 URL 幂等，不删不会更新正文）。正文失效图由 `DocEditor` 打 `data-broken` 换成「图片无法加载」占位（`verify/doc-broken-images.test.ts`） |
| 自然语言问句搜不到任何文档 / 对话上下文总是 `docs=0` | 向量候选回查**不能带查询词条件**（`tsquery`）：语义相似但字面不命中的文档会被整片过滤，混合检索退化成"词法重排"。筛选走 `filterSql`、查询词走 `lexicalSql`（`retrieval/recall.ts`）；度量 `pnpm eval:retrieval`，守卫 `verify/retrieval-eval.test.ts` |
| 打开 `LOOM_RERANK` 后每次检索几十秒 / 重排总 `empty_output` | 重排模型**必须显式配 `RETRIEVAL_RERANK_MODEL` 且用快模型**：旗舰思考模型 12 条候选实测 40s+（预算耗在 reasoning、content 为空）。没配就跳过是设计行为（`retrieval/rerank.ts`，事件 `retrieval.rerank`），不要加"随便取默认模型"的兜底 |
| 自定义任务模板没出现在任务台 / 改了不生效 | 模板只在 `$LOOM_DATA_DIR/agent-tasks/*.json`（默认 `<cwd>/data/agent-tasks`）读取；JSON 严格校验（未知键报错）、id 重复先到先得，坏文件跳过并打 `agent.user_task`（warn）。模板一律派生 `custom`，随下个调度 tick / 页面刷新生效 |
| 订阅源一直不更新 / 收不到新草稿 | 同步挂在 agent worker 旁路：同一订阅 15 分钟节流、单轮最多 20 个、连续失败 5 次自动暂停（`lastError` 在 `/settings/subscriptions` 可见，点「重试」清零）；条目按 `sourceUrl` 幂等，同一条目只会有一份草稿；feed 只按 UTF-8 解码（GBK 源会乱码并写进 `lastError`） |
| 主题页来源数 / 归因在改完后没变，或体检报来源与原声明不一致 | 来源声明是**双写**：`sourceDocIds`（缓存）+ `DocumentSource`（关系层）。任何写来源的路径必须同事务调 `documents/sources.ts` 的 `syncDocumentSources`；读路径先查关系表、无行回落 JSON（守卫 `verify/doc-sources.test.ts`） |
| 合并过的主题页又出现在列表 / 检索 / 来源 / 导航里 | 被并页只是重定向：所有读口径必须走 `documents/taxonomy.ts` 的 `mergedDocWhere()`（列表 / 检索 SQL / 向量 / 导航 / 候选 / `wiki_upsert`），漏一处就出现空壳页；合并 / 撤销走 `wiki/merge-topics.ts`，**不删文档**（守卫 `verify/merge-topics.test.ts`） |
| 已覆盖的标签簇仍显示「待生成主题」，点一次就重复编译 | 簇覆盖不能只看主题页标签：待编译、编译素材、签收闸统一用 `topic-duplication.ts` 的 `planClusterAction`（来源口径，簇成员全量）；`uncoveredClusters` 已删除，别再写标签版判定（守卫 `verify/wiki-topics.test.ts`） |
| 打开块的「编辑 / 追问」面板后，正文左半截被裁、面板右半截也被裁 | 并排布局的判据必须是**实测**聊天区宽度（`canPlaceAsideBeside`，`lib/chat/aside-layout.ts`），不是视口断点：侧栏展开后两栏放不下，固定位移会被 `overflow-x: clip` 裁两边；放不下就退回覆盖式且气泡不挂 `.block-aside`（守卫 `verify/chat-aside-layout.test.ts`） |
| 签收最后一条提案后，任务卡中间卡一段"待签收提案 · N 条"的空壳 | 提案列表与任务状态是两个请求，区块可见性以**列表**为准（状态里的 `pending` 只在列表未到时兜底）；`onChanged` 先本地剔除再后台重取，别 `await` 两个请求才收区（守卫 `verify/chat-task-card.ui.test.tsx`） |

---

## 9. 当前状态与边界

**长期方向**见 §1 与 `docs/00-总览与理念/智库理念与LLM-Wiki融合.md`；里程碑进度看 `PLAN.md`，
各能力实施状态看对应 docs 的状态横幅——**本页不再记"某日期已实施"流水账**。

一句话现状：富渲染对话、文档载体、上下文语义、登录与多用户隔离、团队共享 ACL、
Agent 编排（任务/提案/签收）、智库能力层与感知层、网页剪藏与外部投递均已落地；
新功能先过三条理念与 B1–B7，再对号入座。

**刻意不做**（有触发条件，别提前做）：接真实数据源 / 可运行代码预览块 / 引用来源块 /
事件回传 `emit`。理由与触发条件见 `docs/00-总览与理念/未来可能的扩展（暂不做）.md`。

---

## 10. 文档速查

> **完整索引（7 个业务域 + 状态 + 每篇"什么时候看"）以 [`docs/README.md`](docs/README.md) 为准。**
> 下表只列改代码前最高频的入口；新增 / 归档文档时按 §11 同步三处。

| 文档 | 什么时候看 |
| --- | --- |
| `docs/00-总览与理念/项目计划书.md` | 新人入门第一份：定位、目标形态、红线 |
| `docs/00-总览与理念/第二大脑能力补全方案.md` | 规划知识回流 / 主动推送 / 缺口发现 / 全量导出前（F1 知识回流、F2 待裁决队列已落地，F2 于 2026-12-17 简化为显式待确认一篇一判；F3–F4 待拍板） |
| `docs/00-总览与理念/对标WeKnora与screenpipe的第二大脑补全方向.md` | 规划质量管理类优化前（检索评测闭环 / 重排 / 体检自愈 / 解析器注册表 / 记忆即文档 / 任务自定义；**批 0–3 已实施**：评测、检索链收口、重排 + 片段引用、体检问题生命周期；改检索前后跑 `pnpm eval:retrieval`） |
| `docs/00-总览与理念/智库理念与LLM-Wiki融合.md` | 三条理念权威出处；做 AI 整理归档 / 主题页前必读 |
| `docs/03-文档系统与协作/文档系统方案.md`（+ 写路径 / P2 两篇） | 动 `src/lib/documents/*` / `/api/documents` 前 |
| `docs/03-文档系统与协作/文档标签自动采用与主题编译联动方案.md` | 动标签生成 / 采纳 / 删除 / 主题归属前（标签唯一口径 `documents/tags.ts`） |
| `docs/03-文档系统与协作/团队协作方案.md` | 动共享 / 权限前；新增文档读路径必须过 `access.ts` 闸 |
| `docs/04-知识区与Wiki/智库实施方案.md` | 动 `src/lib/wiki/*`、docKind、source 块前 |
| `docs/04-知识区与Wiki/Wiki主界面重构方案.md` | 动文档区路由 / wiki 组件 / 导航前 |
| `docs/04-知识区与Wiki/Wiki统一索引树方案.md` | 动 Wiki 索引树 / 主题导航归属 / 阅读知识树 / 全局索引快照前 |
| `docs/04-知识区与Wiki/索引树可视化维护与自动归位方案.md` | 动索引自动归位 / 结构工作台 / 拖拽排序 / 导航审计与撤销前 |
| `docs/04-知识区与Wiki/今日上下文重构方案.md` | 动知识库首页「今日上下文」（`WikiToday` / `today/digest` / `daily_brief` 定时派发）前（**P0–P2 已实施 2026-12-26**：信号面板替代每日 AI 日报，空库与无变化不跑模型） |
| `docs/04-知识区与Wiki/图片画廊与对话图片引用方案.md` | 动图片画廊 / 对话右栏「图片」Tab / 把库内图片引入对话 / 主题卡封面与索引页图片带 / 缺描述体检前（**P0–P3 已实施 2026-12-27**：读模型 `lib/media/gallery.ts` + `?w=` 按需缩略图 + 画廊页与右栏入口 + 深链 / 预挂图 / 含共享 + AI 描述（`IMAGE_CAPTION_MODEL` 显式配置）+ 定稿内联图外置 + MCP `list_images` + `?topic=` / `?caption=missing` 与 `images_missing_caption` 体检；不新建图片实体、不新造权限与索引） |
| `docs/04-知识区与Wiki/图片存储与加载策略方案.md` | 动附件存储 / 图片读取缓存 / 对话贴图 / 缩略档位 / 附件巡检前（**P0–P3 已实施 2026-12-29**：正文 960 档位 + 弱 ETag/304 + 缩略图并发去重；对话贴图落库外置 + 请求还原 + 存量迁移脚本；`sha256` + 巡检 + 容量观测；分享引用冻结；不引对象存储、不做文件去重共享） |
| `docs/05-对话与Agent/Agent编排方案.md` | 动 `src/lib/agent/*` 前；**Agent 永不直接改定稿文档** |
| `docs/05-对话与Agent/Agent任务预算与上下文治理方案.md` | 动任务预算 / token 统计 / 软着陆 / 上下文裁剪前（**P0–P3 已实施 2026-12-23**：软预算 + 优雅收尾 + 上下文治理；P4 按需触发，Redis/Agent 框架仅预留边界） |
| `docs/05-对话与Agent/任务对话与对话内任务交互方案.md` | 动对话派发 / 左栏会话分流 / 任务卡 / 工作台派发入口前（**已实施 P1–P3**；任务对话分流、对话内任务工作卡、完成后追问再派发；P4 运行中补充说明暂缓） |
| `docs/05-对话与Agent/对话缓存方案.md` | 动对话 / 消息缓存前 |
| `docs/05-对话与Agent/对话右栏上下文面板方案.md` | 动对话右栏 Tab / 后台任务 / 对话产出与来源 / 文档引用前 |
| `docs/05-对话与Agent/对话产出右栏联动方案.md` | 动对话产出自动弹出 / 右栏「产出」Tab / 三 Tab 悬浮入口 / 任务交付物归属当前对话 / 待签收提案进右栏与右栏源码编辑前（**2026-12-23 已实施；2026-12-25 追加待签收提案**） |
| `docs/05-对话与Agent/MCP服务端方案.md`（+ 外部使用与集成） | 动 `src/lib/mcp/*` / `/api/mcp` 前 |
| `docs/06-工程与基础设施/领域口径单一来源修复方案.md` | 动文档分类 / 任务状态 / 提案状态 / 指标 / 上限语义前 |
| `docs/06-工程与基础设施/部署规范化与自动化方案.md` | 动 CI / 发布流程 / 备份 / `/api/health` / 监控告警前（现状缺口、`ops/` 部署物、CD 与回滚设计、实施批次；**P0–P3 已实施；2026-12-22 首次 Actions 发布成功；人工待办见 §十**） |
| `docs/06-工程与基础设施/依赖清单与引入标准.md` | 写新功能想造轮子 / 引依赖前（B2/B3） |
| `docs/06-工程与基础设施/技术难点与踩坑记录.md` | 排查历史问题前 |
| `docs/06-工程与基础设施/主题色与明暗模式.md` | 动配色 / 图表 / SVG 颜色前 |

---

## 11. 文档规范（写文档前先看这里）

**分工一句话：`docs/` 记"为什么"，AGENTS 记"现在必须照做的是什么"。**

| 该放哪 | 内容类型 |
| --- | --- |
| **AGENTS.md** | 结论、硬规矩、速查表、索引链接。读完能动手就够了 |
| **`docs/*.md`** | 方案对比与选型理由、实施过程、踩坑排错、验收清单、实测数据 |

具体规则：

1. **不复制**：同一件事只在一个地方详细写，另一处留一句结论 + 索引链接。
2. **新增大块内容先看 `docs/` 有没有对应文档**：有 → 加索引；没有 → 先写进 `docs/`。
3. **叙事压缩成结论**：踩坑保留"症状 → 原因 → 规则"三件套，过程进踩坑记录文档。
4. **表格优于段落**，一条规则写一行。
5. **改了行为就顺手改文档**（= B6）。
6. 语言一律**简体中文**；代码注释与提交信息同样。
7. **按业务域分目录**：`docs/` 下固定 7 个子目录，新文档归主要域，不新建目录。
8. **顶部状态横幅**：H1 后第一个 blockquote 为 `> 状态：<已实施/进行中/方案/记录/归档>`。
9. **命名**：文件名用中文描述性名称，与 H1 一致。
10. **链接**：文档间互连用相对路径；源码与文档里引用统一写 `docs/NN-域/X.md`。
11. **索引同步**：新增 / 重命名 / 归档 / 改状态时三处一起改——`docs/README.md`、AGENTS §10（高频表如适用）、文档自身横幅。三处不一致 = 过期文档。
