# MCP 服务端方案

> 状态：已实施

> 记录日期：2026-12-03。定位：**已实施**（M1–M3 当日完成，实施记录与偏差见 §十一）。
> 一句话：把 Loom 的检索与文档读取能力换成 MCP 协议出口，让 Cursor / Claude Desktop
> 等任何 AI 工具直接查自己的智库——"上下文锁在各个工具里不互通"的**输出侧**解法。
>
> 上位文档：`docs/00-总览与理念/智库理念与LLM-Wiki融合.md`（三条理念）、`PLAN.md`「阶段六之后」。
> 输入侧（外部上下文源 / 网页剪藏）另行立项，不在本方案范围。

---

## 一、为什么做

现状的复用闭环只发生在**站内**：对话 → 文档 → 三级注入 → 回到对话。
但真实工作里，人同时在用别的 AI 工具（IDE 里的 Cursor、桌面的 Claude Desktop），
那些工具读不到 Loom 里沉淀的知识——"早上整理出上下文文档拿到别处去用"目前靠手动复制。

MCP（Model Context Protocol）是这些工具通用的外部能力接入协议。
Loom 起一个 MCP 服务端，对方工具就能 `search_docs` / `read_doc`，
**上下文互通从手动复制变成协议直连**。

三条理念逐条过：

| 理念 | 本功能怎么过 |
| --- | --- |
| ① 面向人的展示优先 | 出口是文档原文（markdown），不是向量中间层；对方工具渲染给人看 |
| ② 上下文的联系加强人的联系 | 读到的文档带反链与来源，关联跟着内容一起出去 |
| ③ 关联胜过切换 | 在别的工具里直接查智库，不用切回 Loom 页面翻 |

差异化：**权限对 AI 生效**。每个查询过 `access.ts` 可见性谓词，
共享边界与站内完全一致——Outline / 飞书的导出做不到这一点。

另一个设计意图：工具面引导对方**先读编译好的高频知识（主题页/索引页），长尾才去检索**——
把"RAG 管长尾、Wiki 管高频"的架构原样带到站外，而不是把 Loom 降格成一个裸 RAG 端点。

---

## 二、已拍板决策（2026-12-03）

| 决策点 | 结论 | 理由 |
| --- | --- | --- |
| 传输形态 | **stdio 本地进程**，直连 PostgreSQL | 仿 agent worker 先例（`scripts/agent-worker.ts`）；Web 不开也能用；零网络暴露、零鉴权设计。HTTP 形态等团队/远程场景真实出现再加 |
| 数据通路 | **直连库**，不走 Web API | 走 API 要开着 dev server 且要给进程配登录态，多一层麻烦；业务逻辑在 `src/lib/**`，直连同样全复用 |
| 工具面 | **只读三件套**：`search_docs` / `read_doc` / `list_topics` | 不碰提案制与写路径，风险最小；先验证"别的工具查我的智库"值不值 |
| 协议实现 | **官方 SDK**（`@modelcontextprotocol/sdk`） | 协议仍在演进，手写要跟着追；SDK 成熟省事 |
| 身份绑定 | **环境变量 `LOOM_MCP_USER`（邮箱）** | 零新表零签发流程，符合单人自托管现状；启动时查 User 表绑定 ownerId，查不到拒绝启动。个人访问令牌留给 HTTP 形态一起做 |
| 写入 | **v1 不做** | 将来若要"从外部工具存想法进 Loom"，一律进 Inbox（原料口），不碰定稿 |

---

## 三、架构与数据通路

```
Cursor / Claude Desktop / MCP Inspector
        │  MCP 协议（JSON-RPC over stdio）
        ▼
scripts/mcp-server.ts          ← 薄壳：SDK Server + stdio transport + 身份解析
        │
        ▼
src/lib/mcp/tools.ts           ← 工具层：三个 handler，全部复用现有 lib
        │
        ├─ searchDocumentIds（lib/retrieval/recall.ts，词法 + 向量 RRF）
        ├─ effectiveDocRole / loadVisibility（lib/documents/access.ts）
        ├─ stripInlineImages（lib/documents/images.ts）
        ├─ outlineOf（lib/agent/tools.ts，read_doc 的大纲模式现成）
        └─ prisma（lib/db.ts 单例）
        │
        ▼
PostgreSQL（loom-db，与 Web / worker 共库）
```

分层原则与 agent 一致：**工具逻辑在 `src/lib/mcp/`（可单测），脚本只是传输壳**。
`scripts/mcp-server.ts` 不含业务判断，仿 `agent-worker.ts` 的结构。

### 3.1 身份与权限（不变量，违反即事故）

1. **身份来自配置，不信调用方**：启动时读 `LOOM_MCP_USER` → 查 `User` 表 →
   绑定 `ownerId`；查不到该邮箱 → 打日志并退出（fail fast，不静默降级成"无身份"）。
   工具参数里**没有**任何身份字段，模型无法自报身份。
2. **可见性谓词进每个查询**：每次工具调用 `loadVisibility(userId)` 现查
   （共享关系会变，不做启动时缓存），检索走 `docVisibleSql`，
   单篇读取先过 `effectiveDocRole`（≥ view 才给内容）。
   与站内六条读路径、Agent 工具面同一条闸（`docs/03-文档系统与协作/团队协作方案.md` §4.2）。
3. **只读**：三个 handler 里没有任何 `prisma.*.create/update/delete`。
4. **草稿不出站**：检索与列表固定 `inbox: false`——Inbox 是未签收的原料，
   与"Agent 产物人签收才生效"同一口径。`read_doc` 对 inbox 文档同样拒绝
   （即使 owner 本人调用——草稿的出口在站内整理，不在站外）。

### 3.2 stdio 的硬约束：**stdout 只走协议**

stdio transport 下 stdout 是 JSON-RPC 信道，**任何一行杂音都会断连**。三条规矩：

- 工具层与脚本里禁止 `console.log`；日志一律走 stderr；
- `observability.ts` 的 sink 在本进程装配成 **stderr 输出**
  （仿 `instrumentation.ts` 装配 pino 的先例，但 destination 换 `process.stderr`）；
- Prisma / 依赖库若向 stdout 打印（如警告），启动时重定向兜底。

这是本功能最可能踩的坑，回归里要有一条锁住（见 §七）。

---

## 四、工具面设计

三个工具，命名与 Agent 工具面（`list_docs` / `read_doc`）风格对齐。
（P1 追加 `get_context` / `get_topic` / `get_related` / `list_docs`；P2 追加 `list_images`，见 §4.4。）
**description 写给对方模型看**，承担"先编译知识、后长尾检索"的引导（理念见 §一）。

### 4.1 `search_docs`

| 项 | 设计 |
| --- | --- |
| 入参 | `query: string`（必填）；`limit?: number`（默认 8，上限 20）；`tag?: string`（可选过滤） |
| 通路 | `searchDocumentIds(query, { visibility, inbox: false, tag }, { … })`——词法（ts_rank）+ 向量（pgvector）RRF 融合，**现成函数原样调** |
| 出参 | 每条：`docId` / `title` / `summary` / `docKind` / `updatedAt` / 命中片段（向量命中时给 `ChunkHit` 片段，词法命中时给摘要兜底） |
| 降级 | Ollama 不在线 → `embeddingAvailable()` 为 false → 自动只剩词法路（search.ts 现有行为，零改动）；结果里注明 `mode: "lexical"` 让对方知道召回变窄 |
| description 要点 | "检索个人智库的长尾知识。高频主题优先用 list_topics 读编译好的主题页。" |

### 4.2 `read_doc`

| 项 | 设计 |
| --- | --- |
| 入参 | `docId: string`；`mode?: "outline" \| "full"`（默认 outline） |
| 闸门 | `effectiveDocRole(userId, docId)` ≥ view；inbox 文档拒绝；不存在/无权 → 结构化错误（不泄露"存在但无权"与"不存在"的区别，统一 not_found） |
| 正文处理 | `stripInlineImages` 剥 base64（省对方 token，与检索列/摘要同口径）；`full` 模式超 `MAX_READ_CHARS`（20 000，复用 agent/tools.ts 常量）截断并注明 |
| 出参 | `title` / `docKind` / `updatedAt` / `content`（outline 模式给标题大纲，复用 `outlineOf`）/ `backlinks`（resolved 双链且过可见性，仿 `Backlinks.tsx` 的查询口径） |
| description 要点 | "读一篇文档。先 outline 看结构，确有需要再 full 拿全文。" |

默认 outline 是刻意的：对方模型的上下文也是预算，先大纲后全文与 Agent 工具面
`read_doc` 的两段式一致，也防止一次调用灌爆对方窗口。

### 4.3 `list_topics`

| 项 | 设计 |
| --- | --- |
| 入参 | 无 |
| 通路 | `docKindIn: ["index", "synthesis"]` + `inbox: false` + 可见性谓词，按 updatedAt 倒序，上限 50 |
| 出参 | 每条：`docId` / `title` / `summary` / `docKind` / `updatedAt` |
| description 要点 | "列出智库编译好的主题页与索引页（高频知识的入口）。回答领域性问题前先读这里，再用 read_doc 取全文。" |

docKind 取值以 `lib/retrieval/pack.ts` 的编译知识层为准（`index` / `synthesis`），
不另造名单——将来 docKind 扩展时两处一起改。

### 4.4 `list_docs` / `get_context` / `get_topic` / `get_related` / `list_images`（P1 / P2 追加）

| 工具 | 入参要点 | 通路 |
| --- | --- | --- |
| `list_docs` | `folderId?` / `updatedAfter?` | 复用文档列表读模型（可见、正式文档，最多 20 条） |
| `get_context` | `query` / `budget?` | 复用 `buildContextPack`（三级注入，同对话上下文） |
| `get_topic` | `docId` | 主题页卡片 + 来源文档 |
| `get_related` | `docId` | 代表向量近邻（只返回可见正式文档） |
| `list_images`（P2） | `query?` / `docId?` / `limit`（默认 12，上限 20）/ `offset`（上限 40） | 复用 `lib/media/gallery.ts` 读模型：可见性 + 被并页 + 草稿不出站 + 描述搜索全部同源；图本体走 `/api/attachments/<id>`（登录态） |

### 4.5 错误口径

所有 handler 失败返回 MCP 的 `isError: true` + 一句中文原因（结构化，不落正文）。
不抛裸异常给 transport；参数校验失败由 SDK 的 schema 层直接挡回。

---

## 五、依赖与配置

### 5.1 新增依赖（仅一个）

| 依赖 | 版本 | 用途 | 判定 |
| --- | --- | --- | --- |
| `@modelcontextprotocol/sdk` | ^1.x（安装时取最新稳定） | Server + stdio transport + 工具注册 | 已拍板用 SDK（§二） |

**zod peer 风险（安装时第一件事核对）**：项目用 zod 4（4.6），SDK 历史上
peer 声明过 zod ^3.25。安装时看 pnpm 的 peer 告警：

- SDK 新版已兼容 zod 4 → 直接用，工具入参 schema 用项目现有 zod 4 语法写；
- 若 peer 冲突 → 工具入参改走 SDK 的 **JSON Schema 直传**路径
  （`inputSchema` 给普通 JSON Schema 对象，不依赖 zod），
  schema 本身仍可从 zod 4 的 `z.toJSONSchema()` 派生——单一事实来源不破。
  **禁止**为此把项目 zod 降回 3。

其余零新依赖：tsx / dotenv / prisma 全是现成的。

### 5.2 脚本与环境变量

```jsonc
// package.json scripts 新增
"mcp:server": "tsx scripts/mcp-server.ts"
```

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `LOOM_MCP_USER` | 是 | 绑定身份的邮箱（查 User 表）。缺失或查无此人 → 拒绝启动 |
| `DATABASE_URL` | 是 | 已在 `.env`，dotenv 现成加载（仿 worker） |
| `CUSTOM_OPENAI_EMBEDDING_*` | 否 | 不配则 search_docs 自动词法降级（现有机制） |

### 5.3 客户端接入示例（写进 README / 本方案附录）

Claude Desktop（`claude_desktop_config.json`）/ Cursor（`mcp.json`）同构：

```jsonc
{
  "mcpServers": {
    "loom": {
      "command": "npx",
      "args": ["tsx", "scripts/mcp-server.ts"],
      "cwd": "D:\\code\\loom",
      "env": { "LOOM_MCP_USER": "你的登录邮箱" }
    }
  }
}
```

Windows 注意：部分客户端 spawn 不走 shell，`npx` 解析失败时换
`"command": "cmd", "args": ["/c", "npx", "tsx", "…"]`。
接入文档里两种都给，以 MCP Inspector 实测为准。

**标准接入流程（2026-12-03 补）**：项目级 skill `.qoder/skills/loom-mcp/`——
在 Qoder 里 `/loom-mcp` 一句话完成前置检查、身份解析、连接器注册与冒烟验证；
配套脚本 `scripts/mcp-config.mjs`（skill 内）也能为 Cursor / Claude Desktop
生成配置原文。拿到项目的人不需要手抄本节。

---

## 六、实施分期

| 批 | 内容 | 验收 |
| --- | --- | --- |
| **M1 骨架 + 身份** | 装 SDK（核对 zod peer）；`scripts/mcp-server.ts`（stdio + 身份解析 + stderr sink）；`src/lib/mcp/tools.ts` 空注册；`pnpm mcp:server` | MCP Inspector（`npx @modelcontextprotocol/inspector`）握手成功、tools/list 可见；`LOOM_MCP_USER` 缺失/查无此人时进程拒绝启动且 stderr 有原因 |
| **M2 三件套** | search_docs / read_doc / list_topics 三个 handler + 可见性闸 + 降级口径 | Inspector 里逐工具实测：搜得到、读得出（outline/full）、主题页清单正确；共享给他人的文档可见、未共享的读不到、inbox 读不到 |
| **M3 回归 + 文档** | `verify/mcp-server.test.ts`；真实客户端（Cursor 或 Claude Desktop）接入一轮；AGENTS.md / README 同步 | `npx tsc --noEmit` + `pnpm verify` 全绿；真实客户端里问一个"我的知识库里 X 是什么"能命中并引用 |

工作量预估：M1 半天、M2 一天、M3 半天——业务逻辑零新增，全部复用，
新写的只有传输壳、三个 handler 的组装与测试。

---

## 七、可观测性与回归

### 7.1 事件（进 `LoomEvent`，语义稳定）

| 事件 | 回答什么 |
| --- | --- |
| `mcp.start` | 身份绑定结果（ok / user_not_found / env_missing） |
| `mcp.tool` | 每次工具调用：tool 名 / ok / not_found / invalid_args / error + 耗时 + 结果条数 |
| `mcp.search_mode` | 本次检索 hybrid 还是 lexical（embedding 降级可见） |

硬规矩沿用 §5.9：**只记结构与原因，不落正文与查询词全文**（query 截断记前 40 字符
用于排查足够）；sink 走 stderr（§3.2）。

### 7.2 回归 `verify/mcp-server.test.ts`

工具层在 `src/lib/mcp/`，测试口径仿 `verify/agent-*.test.ts`（真实库或纯函数分层）：

1. 三个工具的入参 schema 合法、默认值正确（limit 上限、mode 默认 outline）；
2. 可见性：未共享文档 read_doc 返回 not_found；inbox 文档拒绝；
3. `stripInlineImages` 生效：含 data URL 的文档出参不含 base64；
4. full 模式超长截断且带注明；outline 模式出大纲不出全文；
5. list_topics 只含 index/synthesis 且不含 inbox；
6. **stdout 纯净守卫**：工具层模块源码扫描无 `console.log`（仿 theme-tokens 的全库扫描思路）。

真实握手不进 Vitest（要 spawn 子进程），归 M1/M3 的 Inspector 与真实客户端验收。

---

## 八、非目标（本期明确不做）

- **HTTP / Streamable HTTP 传输**：等远程或多客户端真实需求，届时连个人访问令牌一起设计；
- **写入工具**（save_to_inbox 等）：等只读出口被真实用起来、确有"从外部存回"的需求；
- **多用户 / 团队令牌**：stdio + 环境变量是单人自托管形态，SaaS 阶段另议；
- **随 dev 自动启动**：MCP 进程由客户端按需拉起，不进 `pnpm dev`（与 worker 的内嵌模式不同——
  worker 是站内功能，MCP 是站外出口，没人连就不该跑）；
- **查询时直连外部源**：`registerContextSource` 的预留形态不在本方案复活（输入侧另行立项）。

---

## 九、风险与对策

| 风险 | 对策 |
| --- | --- |
| SDK 与 zod 4 peer 冲突 | §5.1 的 JSON Schema 直传兜底，禁止降 zod |
| stdout 混入日志导致断连 | §3.2 三条规矩 + 回归扫描守卫；Inspector 实测是 M1 验收项 |
| 对方模型滥调 full 灌爆上下文 | 默认 outline + 20k 截断 + description 引导两段式 |
| 身份配置即身份（本机明文） | 已拍板接受（单人自托管）；HTTP 形态时升级令牌 |
| 共库连接争用 | 与 worker 同口径：本进程查询量极小（人触发），Prisma 默认池足够；不新增连接设施 |
| 提示词注入（文档内容影响对方模型） | 只读出口不执行任何指令；文档内容原样给，边界由对方客户端负责——与分享页同一信任模型 |

---

## 十、与其它文档的关系

- `docs/05-对话与Agent/Agent编排方案.md`：工具面分层（lib 可测 / 脚本薄壳）、身份不变量、观测口径的先例；
- `docs/03-文档系统与协作/团队协作方案.md` §4.2：可见性谓词——本方案新增三条读路径（search/read/topics），全部过闸；
- `docs/03-文档系统与协作/上下文系统设计.md` §六：外部源预留只关**输入侧**，本方案是输出侧，互不冲突；
- `docs/00-总览与理念/智库理念与LLM-Wiki融合.md`：RAG 管长尾、Wiki 管高频——工具面的引导语是这条架构的站外延伸。

实施后：AGENTS.md §10 登记本方案、§4 目录树补 `src/lib/mcp/`、§3 命令表补 `pnpm mcp:server`；
PLAN.md「阶段六之后」对应项勾掉。

---

## 十一、实施记录（2026-12-03）

M1–M3 当日完成。落地物：

| 文件 | 内容 |
| --- | --- |
| `src/lib/mcp/tools.ts` | 三件套 handler + zod 4 schema + `MCP_TOOLS` 清单（业务逻辑全在这，可单测） |
| `scripts/mcp-server.ts` | 传输壳：env 先载 → stderr sink → 身份 fail fast → 低层 Server + stdio |
| `scripts/mcp-smoke.ts` | 端到端冒烟（`pnpm mcp:smoke`）：spawn 真实进程走 JSON-RPC |
| `verify/mcp-server.test.ts` | 33 条回归（schema / 只读不变量 / 权限闸静态扫描 / stdout 纯净 / McpServer 接线） |
| `package.json` | `mcp:server` / `mcp:smoke` 两条命令；依赖只加 `@modelcontextprotocol/sdk` |

验收数据：`npx tsc --noEmit` 干净；`pnpm verify` **1205 条全过**（59 文件，含新增 33 条）；
`pnpm mcp:smoke` 16 项通过（inbox 拒绝实测因库里当时无草稿跳过，静态回归已锁源码判断）。

### 与方案的偏差（实施时才定的）

1. **zod peer 无冲突**：SDK 1.32.2 直接认 zod 4.6.7 为 peer，§5.1 的 JSON Schema
   兜底路径没用上——工具 schema 就是项目现有 zod 4 语法。ListTools 出口仍走
   `z.toJSONSchema(schema, { io: "input" })`（带 default 的字段在入参侧可选）。
2. **用 `McpServer.registerTool`（高层 API）**：实施初版曾用低层 `Server` +
   `setRequestHandler` 让 `invalid_args` 进 `mcp.tool` 事件，但 SDK 1.32 已把低层
   `Server` 标弃用——迁到 `registerTool`，参数校验由 SDK 的 inputSchema 层挡回，
   **invalid_args 不再进 `mcp.tool` 事件**（客户端仍收到结构化错误，冒烟有实测）。
   工具 def 因此同时带 `shape`（registerTool 用）与 `schema`（safeParse/派生用）。
3. **回归口径随仓库惯例**：§7.2 原列的可见性/截断等行为断言要真实库，而
   `verify/` 的惯例是纯函数 + 静态扫描不连库（team-collab 先例）——行为验收
   改由新增的 `pnpm mcp:smoke` 承担（方案原本只写了 Inspector 手测，脚本化更可复跑）。
4. **冒烟脚本不走 shell spawn**：Windows 下 `shell:true` 时 kill 只杀 cmd 壳、
   留下孤立 node 进程；改为 `process.execPath` 直跑 `node_modules/tsx/dist/cli.mjs`。
5. **`read_doc` 无 summary 模式**：与方案一致（outline/full 两段式），Agent 工具面
   的三档式没有照搬——站外出口的默认值更保守（outline）。

### 遗留

- 真实客户端（Cursor / Claude Desktop）接入实测归用户动作，配置示例见 §5.3；
- HTTP 形态 / 写入工具 / 个人访问令牌仍在 §八非目标里，触发条件不变。