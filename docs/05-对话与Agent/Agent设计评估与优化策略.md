# Agent 设计评估与优化策略

> 状态：已实施（**批 1–4 全部实施**：2026-12-23 批 1；2026-12-24 批 2 / 批 3 / 批 4-A / 4-B / 4-C；
> 按 kind 模型配置按拍板暂不做）
>
> 记录日期：2026-12-23。评估范围：`src/lib/agent/**`、`prisma/schema.prisma`
> （AgentTask / AgentProposal / AgentTaskEvent / CompileRequest）、`src/app/api/agent/**`、
> `src/app/today/**`、`src/app/docs/wiki/page.tsx`、`src/components/tasks/**`，
> 以及所有反向引用 `@/lib/agent/*` 的模块。
>
> 关联文档：`docs/05-对话与Agent/Agent编排方案.md`（机制权威）、
> `docs/05-对话与Agent/Agent编排优化建议.md`（B0–B4）、
> `docs/05-对话与Agent/Agent任务预算与上下文治理方案.md`（P0–P3）、
> `docs/05-对话与Agent/对话与Agent边界收敛方案.md`（B1–B4）、
> `docs/05-对话与Agent/提案简化与免确认方案.md`。
>
> 本文只给结论、证据与建议；不改任何既有拍板（提案制红线、不引重型运行时、不自动签收）。

---

## 一、总体判断

**执行骨架是对的，而且比同类自托管项目更克制。**「任务（AgentTask）/ 提案（AgentProposal）/
签收（Review）」三层把「AI 永不直接改定稿」落成了可执行结构；确定性预计算、工具子集隔离、
租约回收、先抢占再落库、`baseUpdatedAt` 复验、软预算与上下文治理、事件留痕，
这些都与业界「有界 Agent 循环 + 最小权限工具 + 人工审批闸 + 可观测性」的最佳实践一致，
不需要推倒重写，也不建议引入 LangGraph / Temporal / Redis 这一层运行时。

**真正需要优化的是四类"结构性腐化"，不是能力缺失：**

| 级别 | 问题 | 本质 |
| --- | --- | --- |
| P0 | **分层方向倒置**：wiki / context / MCP / 通知 / 页面反向 import `lib/agent/*`，同时 agent 又 import wiki，形成业务混杂与概念环 | 领域归属错位 |
| P0 | **状态机与业务口径分散**：任务/提案状态迁移写在 6+ 个文件，scope / maxDocs 语义各分支不一致 | 缺领域收口 |
| P1 | **元数据仍散落**：新增一个 task kind 或 proposal kind 仍要改 7–8 处；预算数字与提示词文案多处重复 | 注册表只做了一半 |
| P1 | **运行时策略耦合 + 可观测/取消短板**：runner 与 tools 职责过重、取消不可协作、多实例路径语义不一致、清理捕获静默 | 运行层可演进 |

另有两类判断：

- **对齐度**：核心机制与业界最佳实践高度一致；明显缺口在「评测闭环（evals）」「协作式取消 /
  检查点恢复」「按 kind 的模型路由与降级」「步骤级延迟/错误分类」——这些是**增强项**，不是返工项。
- **过度设计**：存在少数"机制叠加"（三层唤醒、两级编译队列、四档软预算、多层去重），
  在单机自托管场景下**复杂度高于当前收益**，建议保留但补数据验证，必要时收敛；不需要新增机制。

---

## 二、已经做对、应保持不动的设计

| 设计 | 位置 | 为什么保持 |
| --- | --- | --- |
| 写操作只产提案；例外仅限可逆元数据/固定报告且受偏好门控 | `agent/tools.ts`、`agent/finalize.ts`、`agent/metadata-apply.ts` | 爆炸半径 = 一条可拒绝的提案，是对幻觉最有效的结构防线 |
| 按 kind 隔离工具子集 | `agent/definitions.ts` 的 `tools`、`agent/tools.ts` 的 `buildAgentTools` | 简报任务拿不到 `propose_edit`，防跑偏的关键 |
| 确定性预计算不花 token | `agent/precompute.ts` | 体检规则、聚类、覆盖判定、素材骨架全在代码里跑完；符合「能写成 workflow 就不用 agent」 |
| 确定性骨架 + 无工具模型兜底 | `agent/precompute.ts` 的 `DeterministicReport`、`runner.ts` deterministic 分支 | 小模型/Ollama 也能产出可用报告，失败面小 |
| 先抢占再落库 + `baseUpdatedAt` 复验 | `agent/review.ts`、`agent/proposals.ts` | 双击/双标签页签收只生效一次；并发冲突走 stale 而非覆盖 |
| 租约 + 重试上限 + 优先级 | `agent/queue.ts`、`agent/types.ts` | 崩溃可恢复；坏配置不会无限烧钱 |
| 软预算四档 + 步间裁剪 + 全文配额 | `agent/budget.ts`、`agent/context.ts` | 累计 token 是平方增长，软着陆显著降低"跑一半白烧" |
| 纯函数与 IO 分文件 + `verify/agent.test.ts` | 各 `*.ts` | 预算、scope、租约、聚类、提示词契约可离线回归 |
| 事件门面 + 只记结构不记正文 | `agent/runner.ts`、`observability.ts` | 签收率、失败原因、成本分布可观测 |

---

## 三、问题清单与证据

### P0-1 分层方向倒置：业务混杂与概念环

**证据（非 agent 模块反向依赖 agent）：**

| 文件 | 依赖 | 问题 |
| --- | --- | --- |
| `src/lib/wiki/topics.ts:21-25` | `@/lib/agent/clusters` 的 `normalizeClusterTag` / `uncoveredClusters` / `ClusterDoc` | 主题派生层依赖 Agent 层，而 Agent 的 `wiki_compile` 又依赖 wiki |
| `src/lib/mcp/tools.ts:3` | `@/lib/agent/tools` 的 `MAX_READ_CHARS` / `outlineOf` | MCP 只读层为了两个通用工具函数，引入了含 prisma 与全部任务工具的重模块 |
| `src/lib/context/semantics.ts:33` | `@/lib/agent/compile-signal` 的 `notifyMembership` | 语义流水线写路径反向触发 Agent 自动化 |
| `src/app/api/documents/[id]/route.ts:22`、`src/app/api/wiki/import/route.ts:8` | 同上 `notifyMembership` | 文档/导入路由直接依赖 Agent 自动编译信号 |
| `src/lib/wiki/load.ts:1` | `@/lib/agent/queue` 的 `getInFlightWikiCompileTags` | Wiki 读模型查询 Agent 队列表（SQL 仍在 wiki/load 里自拼） |
| `src/app/docs/wiki/page.tsx:14-16` | `agent/brief` / `agent/cleanup` / `agent/proposals` | 页面自拼「今日上下文是否已存在 / 重复简报计数」业务口径（违反 AGENTS §7.2-15） |
| `src/lib/notifications/load.ts:13-16`、`feed.ts:18` | `agent/proposals`、`agent/work-overview`、`agent/task-status`、`agent/types` | 通知中心消费 Agent 内部实现而非领域读模型 |

**Agent 侧的反向依赖**：`src/lib/agent/compile-signal.ts:3-6` import `wiki/membership`、
`wiki/sources`，再调用 `agent/compile-queue`——`agent ↔ wiki` 形成概念环。

**判断**：不是"代码放错文件夹"这么简单，而是**领域边界没有定义**。`clusters.ts`（标签聚类 +
覆盖判定）、`outlineOf` + 阅读上限（文档阅读口径）、`brief` 判定（简报识别）本质都是
**knowledge/document 领域能力**，不应由 Agent 拥有；`notifyMembership` 是「文档写后事件」，
应由写路径发事件、Agent 作为订阅者消费，而不是写路径反向调用 Agent。

**策略**（不改行为，仅搬移 + 反向依赖）：

1. `agent/clusters.ts` → `src/lib/wiki/clustering.ts`（或 `lib/documents/tag-clusters.ts`），
   归 Wiki/文档领域；`agent` 依赖它，`wiki/topics.ts` 不再依赖 `agent`。
2. `outlineOf`、`MAX_READ_CHARS`、`MAX_FULL_READ_DOCS`、文档阅读/摘要组装 → 
   `src/lib/documents/read.ts`；`agent/tools.ts` 与 `mcp/tools.ts` 共同消费。
3. 简报判定 `agent/brief.ts` → 并入 `src/lib/documents/taxonomy.ts` 的简报口径
   （或其旁边的 `documents/brief.ts`），`agent` 与页面共同消费同一读模型；
   `docs/wiki/page.tsx` 的「今日上下文状态 / 重复计数」下沉为 `wiki` 或 `today` 读模型函数。
4. `notifyMembership` 改为领域事件/端口：在 `lib/wiki`（或 `lib/events`）定义
   `emitDocMembershipSignal` / 注册订阅者，`agent/compile-signal.ts` 在应用启动/服务端入口注册订阅；
   路由与 `semantics.ts` 只发事件，不认识 Agent。若不想引入事件总线，至少把
   `compile-signal` 的调用点收敛到 `lib/wiki` 写路径里的一次转调，禁止各路由直接 import Agent。
5. 依赖方向约定写进守卫测试：`documents / wiki / context / mcp / components` 不得 import
   `@/lib/agent/*`（`agent` 单向依赖它们）。

---

### P0-2 任务/提案状态迁移分散，缺少状态机唯一入口

`task-status.ts` 是**标签与分组**的唯一来源，但**状态迁移规则**仍散落：

| 位置 | 迁移 |
| --- | --- |
| `src/lib/agent/queue.ts:290-298` | queued → running（抢占、attempts+1） |
| `src/lib/agent/queue.ts:383-386` | running → queued（租约回收） |
| `src/lib/agent/queue.ts:442-464` | running → done / awaiting_review |
| `src/lib/agent/queue.ts:473-518` | running → failed / queued（重试） |
| `src/app/api/agent/tasks/[id]/cancel/route.ts:22-25` | queued → canceled（路由直接写表） |
| `src/lib/agent/cleanup.ts:249-270` | awaiting_review → done / expired，提案 → stale |
| `src/lib/agent/review.ts:381-393` | awaiting_review → done（`closeTaskIfReviewed`） |
| `src/lib/agent/rerun.ts:24-28` | 旧任务标记 `supersededByTaskId` |
| `src/lib/agent/worker.ts` | 启动/周期回收（间接） |

**风险**：
- 同一语义出现两份实现：`closeTaskIfReviewed`（签收时收敛）与 `reconcileStuckTasks`
  （巡检收敛）各自判断"pending=0 → done"，口径靠人工同步。
- 新增状态/分支时容易漏掉 `supersededByTaskId` 过滤或终态守卫（目前各查询各自带条件）。
- 路由直接写状态，绕过 `queue.ts` 的事件与审计（`cancel` 路由手写 `logEvent` + `appendTaskEvent`）。

**策略**：
1. 新增 `src/lib/agent/task-machine.ts`：导出允许迁移表 + 纯函数 `canTransition` 与
   带事务/条件更新的 `transitionTask(id, from, to, patch)`（内部 `updateMany where status in from`，
   统一写事件与任务时间线）。`queue.ts`、`review.ts`、`cleanup.ts`、`rerun.ts`、`cancel` 路由全部走它。
2. `closeTaskIfReviewed` 与 `reconcileStuckTasks` 收敛到同一 `settleReviewedTask`：
   "pending=0 → done；pending=0 且无人工动作 → expired；超期 → expired + 提案 stale"。
3. 增加纯函数迁移矩阵测试（所有 from→to 组合、终态不可回溯、superseded 标记规则）。
4. 提案状态同理可收敛（见 P1-2），至少把"抢占 pending"的 `updateMany` 封装成
   `claimProposal(id, ...)`，消除 review/metadata-apply 中多次手写。

---

### P0-3 scope 与 maxDocs 语义漂移（静默失效）

**证据 1：`scope.inboxOnly` 被多数 kind 静默忽略。**
`src/lib/agent/scope.ts:16-41` 只处理 `folderId / docIds / tag / sinceDays`，不处理 `inboxOnly`；
而 `agent/prompts.ts:30-40` 的 `describeScope` 会向模型声明「只看收件箱草稿」。
`precompute.ts` 中：
- `lint_audit`（108-210）、`daily_brief`（212-270）、`wiki_compile`（272-372）都只用
  `...scopeFilters(scope)`，**没有** `inboxOnly` 过滤；
- `wiki_organize`（374-426）**完全不消费 scope**，只按全量索引树与 `budget.maxDocs` 截取未归入主题；
- 只有 `custom`（429-441）和 `inbox_triage`（隐含 inbox）处理了 `inboxOnly`。

结果是 `dispatch_task(inboxOnly=true)` 对体检/简报/编译/整理索引均无效，且提示词与素材对模型
说的是另一套范围——这是"作用域安全假设"的静默松动。

**证据 2：`budget.maxDocs` 不是预算，只是预计算查询上限。**
- `precompute.ts:69/114/226` 用 `take: budget.maxDocs`（收件箱/体检/简报），
  `wiki_compile` 硬编码 `take: 200`（287 行附近），`wiki_organize` 用 `slice(0, budget.maxDocs)`；
- `runner.ts` 从不检查"本次触及/提案的文档数 ≤ maxDocs"，`maxDocs` 也不参与工具层的读取限制；
- `definitions.ts` 中 `lint_audit.maxDocs=200`、`wiki_compile.maxDocs=20` 等含义随分支而变。

**策略**：
1. `scope.ts` 增加 `inboxOnly` 及"作用域不适用"的显式声明：给每个 kind 定义
   `appliesScope: { inboxOnly, tag, folderId, docIds, sinceDays }`，不适用的字段若用户传了，
   要么拒绝建任务（422），要么在 prompt 明确"本任务忽略该字段"，不允许静默丢弃。
2. `wiki_organize` 明确其 scope 语义（当前只吃 `docIds` 才有意义），或直接声明仅支持默认范围。
3. 加等价性测试：给定 scope，所有 precompute 候选集必须落在 narrow 后的集合内（按 kind 参数化）。
4. 把 `maxDocs` 重命名/重新定义为 `scanLimit`（仅预计算取数上限）或真正在工具层执行
   "最多触碰 N 篇文档"配额（与 `FullReadBudget` 同款账本），两者选一，不要继续一名两义。

---

### P1-1 元数据注册表只完成了一半：新增一个 kind 仍要改 7–8 处

`definitions.ts` 已收敛 label / defaultGoal / guide / tools / budget / card，但同属 kind 元数据的
其余字段仍在各自文件里用 `Record<TaskKind, …>` 或专属类型重复登记：

| 位置 | 内容 |
| --- | --- |
| `src/lib/agent/definitions.ts:42-315` | 主注册表（label/goal/guide/tools/budget/card） |
| `src/lib/agent/precompute.ts:62-441` | 每个 kind 的预计算分支（if 链，无类型约束） |
| `src/lib/agent/reports.ts:13-20` | `AUTO_FILE_REPORT_DOC_KIND`（`Record<TaskKind,…>`） |
| `src/lib/agent/results.ts:11-42` | `COPY` 结果化文案（`Record<TaskKind,…>`） |
| `src/lib/agent/chat-prompts.ts:9-16` | `TASK_CHAT_PROMPTS`（`Record<TaskKind,…>`） |
| `src/components/tasks/task-kind-visual.ts:19-26` | `TASK_KIND_ICONS`（`Record<TaskKind,…>`） |
| `src/lib/agent/queue.ts:64` | `DEDUPE_KINDS`（`["daily_brief","lint_audit"]`） |
| `src/lib/agent/cleanup.ts:75` | `DEDUPE_TASK_KINDS`（与上一行重复的同一列表） |
| `src/lib/agent/scheduler.ts:77` | `ScheduledKind`（`"daily_brief" \| "lint_audit"`） |
| `src/lib/agent/chat-tool.ts:39` | `z.enum(TASK_KINDS)` + 中文枚举说明手写 |
| `src/lib/agent/runner.ts` / `finalize.ts` | 少数 kind 特判（`isReportTaskKind` 等） |

**判断**：`Record<TaskKind, …>` 能保证编译期穷尽，但**新增 kind 仍要逐一改 8 个文件**，
且 `DEDUPE_KINDS` 与 `DEDUPE_TASK_KINDS` 已经是重复列表；`ScheduledKind` 是手写子集。
这违背「新增任务只注册一个对象」的目标（`definitions.ts` 顶部注释）。

**策略**：把 `TaskDefinition` 扩成真正的"任务插件描述"：

```ts
interface TaskDefinition {
  kind: TaskKind;
  label: string;
  defaultGoal?: string;
  guide: string;                  // 或 guide: () => string
  tools: readonly ToolName[];     // 用工具名常量联合类型，编译期挡拼写漂移
  budget: TaskBudget;
  card: TaskCard | null;
  chatPrompt: string;             // 从 chat-prompts.ts 迁入
  iconKey: TaskIconKey;           // 记录层只存 key，组件层映射 → LucideIcon
  resultCopy: { done: string; pending: string; docCta: string };
  autoFileReport?: AutoFileReportDocKind; // reports.ts 映射迁入
  dedupe?: { scope: "owner" | "tag"; statuses: ... }; // queue/cleanup 共用
  schedule?: { at: string; weekday?: number; prefsGate?: "autoLintWeekly" }; // scheduler 派生
  precompute: PrecomputeHandler;  // 或单独 registry: Record<TaskKind, PrecomputeHandler>
}
```

- `scheduler.ts` 的 `ScheduledKind` 从 `TASK_DEFINITIONS` 中"带 schedule 的 kind"派生；
- `queue.ts` 的去重策略、`cleanup.ts` 的重复收敛、`results.ts` 文案、`chat-prompts.ts` 全部从定义派生；
- `guide` 里的策略数字（读取篇数、步数、预算）改为模板插值（见 P1-4），避免注册表与提示词漂移；
- 工具名类型化：`TOOLS_BY_KIND` 用 `readonly AgentToolName[]`，`buildAgentTools` 的 `all` 表
  用 `Record<AgentToolName, …>` 构造，漏注册/拼错直接编译失败。

---

### P1-2 提案类型的 `switch` 分散在多处

新增一个 proposal kind 目前需要改：

| 位置 | 内容 |
| --- | --- |
| `src/lib/agent/types.ts:96-105,340-358` | `PROPOSAL_KINDS`、`PROPOSAL_KIND_LABELS`、`LOW_RISK_PROPOSAL_KINDS` |
| `src/lib/agent/proposals.ts:155-197` | `parseProposalPayload` 的 switch + 各 schema |
| `src/lib/agent/review.ts:110-322` | `acceptProposal` 的大段分支（含事务与派生） |
| `src/lib/agent/views.ts:103-176` | `toPendingProposalView` 的视图 switch |
| `src/lib/agent/work-overview.ts:372-392` | `summarizeProposal` 的文案 switch |
| `src/components/tasks/ProposalReview.tsx` | 审阅渲染分支 |
| `src/lib/agent/proposals.ts:331-339` | `createAgentProposal` 里"哪些 kind 不需要 targetDocId"的手写集合 |

**风险**：遗漏某一处时编译不一定报错（`Record` 只保证标签穷尽，switch 的 `default` 会静默降级），
新增 kind 的接入成本高且易漏审阅展示。

**策略**：以 kind 为键的**提案描述表**（服务端）：

```ts
interface ProposalKindDef<K extends ProposalKind> {
  labels: string;
  risk: "low" | "review";           // 替代 LOW_RISK_PROPOSAL_KINDS
  requiresTargetDoc: boolean;       // 替代手写集合
  schema: z.ZodType<PayloadOf<K>>;
  summarize: (payload, ctx) => ProposalSummary;
  toView: (payload, ctx) => ViewPart;   // 或保留 views 内集中表
  accept: (proposal, payload, ctx) => Promise<ReviewOutcome>; // 可选：先收敛 switch 为表驱动
}
```

不要求一步把所有 accept 分支塞进对象字面量（类型复杂），可以先做
**`PROPOSAL_DEFS: { [K in ProposalKind]: ProposalKindDef<K> }`** 把
labels / risk / requiresTargetDoc / schema / summarize 收口，`review.ts` 保留单入口 + 分函数，
`parseProposalPayload` 直接查表，UI/读模型只消费 `PROPOSAL_DEFS`。

---

### P1-3 运行器与工具层职责过重、策略耦合

**证据**：
- `src/lib/agent/runner.ts` 的 `execute`（69-467 行）同时负责：模型解析、预计算、
  无工具模型确定性分支、预算水位与提示注入、上下文裁剪、步骤循环、工具调度、
  全文读取候选收集、收尾判定、部分完成软着陆、DB 计数与事件。
- `src/lib/agent/tools.ts` 超千行，12 个工具都在一个文件里；每个工具闭包自己读偏好
  （`proposeTagsTool` / `proposeMoveTool` 各自调 `getAgentPrefs` + `applyTagChange` / `applyMove`
  + 事件），与 `review.ts`、`metadata-apply.ts` 的接受路径重复了"低风险自动生效"的分支。
- 运行期状态用松散 bag `AgentRunState`（`tools.ts:52-60`）：`finish / deliverable / wrapUp / readBudget`。
  其中 `wrapUp` 是预算策略向工具层的泄漏（`readDocTool` 读 `state.wrapUp` 拒绝 full），
  策略与执行工具之间没有显式接口。

**策略**：
1. 拆 `runner.ts` 为单职责模块（行为不变、先搬移）：
   - `run-loop.ts`：单步调用 provider、收集 toolCalls、写 step 事件；
   - `run-policy.ts`：预算水位判定、wrap-up 切换、裁剪触发、收尾决策（纯函数优先）；
   - `run-finalize.ts`：`finalize / finishPartial / finishAgentTask` 的统一终态收口；
   - `runner.ts` 只保留编排。
2. 拆 `tools.ts` 按领域：
   `tools/read.ts`（list/read/search/related）、`tools/propose-doc.ts`（new/merge/edit/links）、
   `tools/propose-meta.ts`（tags/move/structure）、`tools/finish.ts`；
   保留 `buildAgentTools` 作为组装入口与工具名常量。
3. 把"低风险自动生效"收敛到一处：`maybeAutoApplyLowRisk(kind, input)`（内部查偏好、
   调 metadata-apply、打 `agent.proposal.auto_applied`），工具只调用它；与
   `review.ts` 的 accept 路径共用判定函数。风险分档（是否允许批量/自动）统一到
   P1-2 的 `PROPOSAL_DEFS[*].risk`。
4. `AgentRunState` 改为显式 `RunContext`（只读 `task/scope/budget/policy`）+
   `RunLedger`（可变账本：`readBudget`、`deliverable`、`finish`、`wrapUp` 由策略写入），
   read 工具只依赖一个 `readPolicy` 接口（`canFullRead()`），不直接读预算开关。

---

### P1-4 预算/配额数字与提示词多处重复，易漂移

| 口径 | 出现的多处位置 |
| --- | --- |
| 每任务最多完整读 2 篇 | `src/lib/agent/context.ts:17`（`MAX_FULL_READ_DOCS`）；`definitions.ts:142-143`（提示词"本次任务最多完整读 2 篇"）；`precompute.ts:205-208`（素材里"最多 read_doc 全文 2 篇"） |
| 单次 full 读取 20k 字符 | `agent/tools.ts:49`（`MAX_READ_CHARS`）；`mcp/tools.ts:3,268,578` 直接引用；`definitions.ts` 文案未带数字但工具描述动态拼 |
| 步数 / token 预算文案 | `definitions.ts` 各 kind 提示词手写"最多 10 步"类描述，与 `budget` 对象分离 |
| 简报/体检自动入库白名单 | `reports.ts:13-20` 与 `definitions.ts` 预算/文案分别维护 |
| 重复任务 kind 列表 | `queue.ts:64` 与 `cleanup.ts:75` 两份相同 `["daily_brief","lint_audit"]` |

**策略**：所有"会影响提示词行为"的常量必须**只在代码里定义一次**，提示词通过
`guide((c) => \`…最多 ${c.maxFullReadDocs} 篇…\`)` 或模板占位符注入；
`precompute` 的素材文案同样引用同一常量；`cleanup/queue` 的去重列表从 `TaskDefinition.dedupe` 派生；
`MAX_READ_CHARS / outlineOf` 搬迁到文档域模块（见 P0-1）后由 MCP 与工具共享。
补一条守卫测试：扫描 `definitions.ts` / `precompute.ts` 中的敏感数字字面量，禁止与常量脱钩。

---

### P1-5 并发、取消与多实例路径的短板

| 现象 | 证据 | 影响 |
| --- | --- | --- |
| 全局单循环串行 | `worker.ts:128-133`，`claimNextTask(new Set(), …)` | 一个 15 分钟的 `wiki_compile` 会阻塞**所有用户**的任务（多用户隔离已上线，不再只是"同 owner 串行"） |
| 忙集参数恒空 | 同上注释"单循环没有并发，忙集恒空" | `claimNextTask` 已设计的 owner 互斥能力闲置 |
| `SKIP LOCKED` 路径忽略 `busyOwners` | `queue.ts:311-337` | 若启用 `LOOM_AGENT_SKIP_LOCKED=1` 又开并发，同 owner 可能被不同事务同时抢到（`NOT EXISTS running` 彼此不可见未提交更新） |
| 抢占 N+1 与候选上限 | `queue.ts:269-304`：`take: 10` + 逐候选 `count` | 量大时浪费；前 10 条都属于忙 owner 时其他 owner 的任务被饿住 |
| 运行中不可取消 | `cancel/route.ts` 只撤 queued；`runner.ts:268` 循环内从不检查任务状态 | 用户取消/改主意只能等超时或跑完，继续烧 token；15 分钟编译尤其明显 |
| `findActiveWikiCompile` 用 `take: 50` + JS 过滤 tag | `queue.ts:78-89` | 违反 AGENTS §7.2-17（`take` 不是业务全集）：在途编译超过 50 条时去重可能漏判 |
| `getInFlightWikiCompileTags` 同理 `take: 100` | `queue.ts:92-108` | UI「处理中」可能漏标 |
| worker 周期任务 catch 静默 | `worker.ts:97-127` 多处 `catch {}` | 违反可观测性规矩：数据库抖动/自动并入失败没有事件可查 |

**策略**：
1. **协作式取消**：runner 每步开始前用一次轻查询（或 5s 内存缓存）检查任务是否已被标记取消；
   `cancel` 路由允许取消 running（写 `canceled` + 设置 `cancelRequestedAt` 或直接状态判断），
   循环内发现终态即 `return`（不写覆盖终态）。保留"排队中可立即取消"的现状。
2. **同进程小并发**：worker 支持 `LOOM_AGENT_CONCURRENCY=N` 个并行循环，共享一个
   `busyOwners` 集合（同 owner 仍互斥，不同 owner 可并行）；首次上线保持默认 1，行为不变。
   `SKIP LOCKED` 路径补上 `busyOwners` 语义（查询排除忙 owner）或明确只在单循环使用。
3. `claimNextTask` 改为单条 SQL（`FOR UPDATE SKIP LOCKED` 作为默认实现，或 CTE 一次选出
   非忙 owner 的第一条），消除 `take: 10` 与 N+1；`findActiveWikiCompile` 改用
   `CompileRequest`/索引化字段（见 P2-1）做 SQL 过滤。
4. worker 周期旁路失败的 `catch` 统一 `logEvent("agent.worker", { outcome: "sweep_error", job, message })`。

---

### P1-6 事务/幂等细节与入队去重口径

| 问题 | 证据 | 建议 |
| --- | --- | --- |
| 提案 supersede 与 create 非原子 | `proposals.ts:349-373`（先 `updateMany` 标旧，再 `create`） | 包进同一事务；或加"同 owner+targetDocId+kind 的 pending 部分唯一索引"兜底（参考 AgentTask 去重索引） |
| `wiki_compile` 按 tag 去重无 DB 约束 | `queue.ts:159-170` 只靠应用层查 | 建任务侧加部分唯一索引（需索引化 tag 列，见 P2-1）或加 owner 级创建锁 |
| 去重只覆盖 `queued/running`，不含 `awaiting_review` | `queue.ts:120-125`、`isDedupedKind` | 手动连点简报/体检可能产生两条待签收任务，目前靠 `dedupeBriefArtifacts` 人工清理兜底；建议把"在途"扩展到 `awaiting_review`（或明确产品期望并在 UI 上提示） |
| `updateTaskProgress` 每步覆盖整个 output JSON | `queue.ts:400-405` | 目前只写 stats 尚安全，但重试/续跑会丢上一轮统计；建议 output 拆分为 stats 子键合并写，或独立列 |
| `attempts` 同时服务"抢占计数"与"重试次数" | `queue.ts:296,485` | 语义可接受但需注释锁死；若将来区分需拆分 |

---

### P2 级（体验/性能/可维护性）

1. **JSON 字符串列迫使业务逻辑回内存过滤**：`scope`/`payload`/`output` 全是字符串，
   于是出现 `briefPayloadWhere` 的 `contains` 片段匹配（`brief.ts:39-47`，注释承认是超集）、
   `findActiveWikiCompile` 的 JS 过滤、`sumTaskTokens` 的逐行 `JSON.parse`。
   短期可保留（项目 schema 约定），但应把**高频查询字段**（如 `AgentTask.scopeTag`、
   `AgentTask.output.stats.tokens` 的日汇总）落成独立索引列或派生表，避免 `take` + 内存判断；
   PostgreSQL 若放宽约定可评估 `jsonb` + GIN。
2. **信号层每次页面打开实时扫描**：`signals.ts:194-295` 并行 8 个查询 + 多轮补充查询，
   `loadHotTopicCount`（301-339）还要扫近 30 天 assistant 消息（`content contains "source"`，take 300）。
   `/today` 与任务台都会触发；库大后是首屏瓶颈。建议先加耗时事件观测，必要时缓存 60s
   或落轻量计数表（触发条件：首屏 > 300ms 或消息表扫描成为慢查询）。
3. **文档页自拼简报口径**：`docs/wiki/page.tsx:98-140` 直接 parse proposal payload、
   判重简报；应下沉为 `wiki/home` 读模型（同时解决 P0-1）。
4. **提示词与代码同文件**：`definitions.ts:72-313` 存了大段中文策略，修改提示词会触发代码 review
   但无版本/对比；建议至少把 guide 拆成 `prompts/kinds.ts` 或模板函数，并在 `verify` 里做
   关键契约快照（已有部分），为未来 eval 做准备。
5. **文档状态漂移**：`docs/README.md` 仍把《Agent编排优化建议》标为「📋 方案 / 未实施」，
   但其 §十 已记录 B0–B4 完成。按 AGENTS §11 同步状态（属于文档债，非代码问题）。

---

## 四、与业界 Agent 最佳实践的对照

| 最佳实践 | Loom 现状 | 结论 |
| --- | --- | --- |
| 有界循环 + 明确终态（OpenAI Agents SDK / Anthropic《Building Effective Agents》） | 步数/预算/超时 + 强制 `finish_task`；没有 finish 不算完成 | ✅ 对齐 |
| 能确定性完成的不交给模型（workflow vs agent） | `precompute` 跑规则/聚类/骨架；无工具模型有确定性分支 | ✅ 对齐，且做得较彻底 |
| 工具最小权限与子集隔离 | `TOOLS_BY_KIND` 按 kind 裁剪；任务工具不进聊天 Registry | ✅ 对齐 |
| 工具 schema 单一事实源（校验/表单/示例三用） | Zod schema + `zodToJsonSchema` | ✅ 对齐 |
| HITL 审批闸（human-in-the-loop） | 提案制 + 逐条签收；低风险批量；L0 例外受偏好控制 | ✅ 对齐，红线坚持得好 |
| 提示词注入防护 | 共同前言声明 + `<<<DOC>>>` 包裹 + 写操作只产提案 | ✅ 对齐 |
| 预算/上下文治理 | 软预算 4 档 + 步间裁剪 + 全文配额 | ✅ 对齐（部分项目的 advanced 能力） |
| 队列可恢复 | 租约回收 + 重试上限 + 优先级 + 唤醒 | ✅ 对齐（自托管轻量实现） |
| 结构化可观测 | `agent.*` 事件族 + turnId；只记结构 | ⚠️ 基本对齐，缺 step 延迟/错误分类/指标聚合 |
| 评测驱动迭代（evals） | 仅有单元/契约测试 + 签收率/拒绝原因字段；无 golden set / 回归基线 | ❌ 缺口（最大的一项） |
| 检查点 / 断点续跑 | 失败重试从头开始，只保留已写提案 | ❌ 缺口（可作为未来扩展） |
| 协作式取消 | 只能取消 queued | ❌ 缺口（见 P1-5） |
| 模型路由/降级 | 任务级固定 model + env 默认；失败同模型重试一次 | ❌ 缺口（按 kind 选模型/fallback 属增强） |
| 记忆/个性化 | 无用户偏好注入（简报长度、标签语言等） | ❌ 缺口（已在优化建议 B3 待办） |
| 可复现的任务描述 | `TaskDefinition` 有注册表，但其余元数据散落 | ⚠️ 半完成（见 P1-1） |

**结论**：不需要引入 Agent 框架（LangGraph / OpenAI Agents SDK / Temporal / Redis）。
当前形态是"自研的工作流 + 有界 Agent 循环"，对 Loom 这种单一知识库场景是正确取舍；
缺的是**评测闭环**与**运行体验（取消/并发/路由）**，而不是新的编排范式。

---

## 五、是否存在过度设计（逐项判断）

| 机制 | 位置 | 判断 |
| --- | --- | --- |
| 三层唤醒（本地闩锁 + PG LISTEN/NOTIFY + 指数退避轮询） | `agent/wakeup.ts`、`worker.ts` | **偏重但可保留**。单机自托管轮询 5s 已足够；`LISTEN` 长连接 + 重连循环增加排查面。建议：仅在确认任务派发延迟影响体验或部署多进程时启用，否则默认退化为纯轮询（保留开关、默认关） |
| 两级队列（CompileRequest 抗抖/冷却/日预算/失败熔断 + AgentTask 去重） | `compile-queue.ts`、`queue.ts` | **复杂度偏高**。护栏方向对（防连环烧 token），但 6 个常量 + 4 道护栏 + 独立队列表，维护成本高。建议保留，补一条事件聚合看它拦截了多少、节约多少；无数据时可把"并入"直接降级为写入点判定 + 立即建去重任务 |
| 四档软预算 + 收尾预留 + 工具层拒读 + 步间裁剪 | `budget.ts`、`context.ts`、`runner.ts` | **合理**，问题不在档位，而在阈值全是全局硬编码、与 kind 预算解耦（`warn 0.7 / wrapup 0.85 / exhausted 0.95`）；可按 kind 配或至少集中常量 |
| 多层去重（`DEDUPE_KINDS`、wiki tag 去重、`briefAvailableToday`、`dedupeBriefArtifacts`） | `queue.ts`、`scheduler.ts`、`cleanup.ts` | **有重复实现**（P1-6）；不是过度设计，是缺统一策略 |
| 双抢占路径（默认乐观更新 / `SKIP LOCKED` 开关） | `queue.ts:269-337` | **半成品**：两套语义要人工保持一致；建议统一为一条 SQL（PG 原生队列），删除开关分支 |
| 多处 `AgentPrefs` 开关 + L0 例外 | `preferences/server.ts:104-122` | **可接受但需收口**：例外把部分写操作绕过提案，分支散落在工具与 finalize；风险分档表（P1-2）统一后复杂度会降下来 |
| `IMPLEMENTED_KINDS` 门（现等于全部 kind） | `types.ts:40-47` | 低收益，可保留（为未来新 kind 的诚实失败留口） |

**总评**：没有"炫技式过度设计"，多数机制都有问题驱动；真正需要治理的是**机制叠加后的维护成本**
（尤其唤醒 + 两级队列 + 多层去重），建议以"数据是否证明它有用"为准绳收敛，而不是继续加新机制。

---

## 六、建议的优化批次（本次不改代码）

> 原则：先"不动行为"地搬移与收口（可独立回归），再动状态机/并发，最后补评测与扩展。
> 每批均要求 `npx tsc --noEmit` + 相关 `pnpm verify` 通过。

### 批 1：领域边界与重复常量（低风险、不改行为） ✅ 已实施 2026-12-23

> 实施结果简述：`agent/clusters.ts`→`wiki/clustering.ts`；`outlineOf`/`MAX_READ_CHARS`/`MAX_FULL_READ_DOCS`→`documents/read.ts`；
> `agent/brief.ts`→`documents/brief.ts`；`/docs/wiki` 今日上下文读模型下沉到 `lib/today/wiki-home.ts`；
> `notifyMembership` 改为 `wiki/membership-signal` 端口（Agent 模块加载/启动期注册，订阅表挂 globalThis）；
> `lib/wiki/load.ts` 去掉代理 import（在途标签查询移到 `today/wiki-home.ts`）；重复合并（loadEditableDoc / parseStringArray /
> `DEDUPE_KINDS` 单源 / 提示词数字插值）；`scope.inboxOnly` 生效 + `SCOPE_APPLICABLE` 校验（wiki_organize 传 scope 422）；
> `maxDocs` 重命名 `scanLimit`（历史行兼容读取）；worker 旁路 catch 补 `agent.worker` 事件；`findActiveWikiCompile` 改 SQL jsonb 过滤；
> 守卫测试 `verify/agent-boundaries.test.ts`（依赖方向 / 重复合并 / scope 接线 / 读模型下沉）。

1. 搬移 `clusters.ts` → `lib/wiki/clustering.ts`；`outlineOf` / `MAX_READ_CHARS` →
   `lib/documents/read.ts`；简报识别并入 `documents` 简报口径；`docs/wiki/page.tsx` 日内简报
   读模型下沉。
2. `notifyMembership` 改事件/端口，去掉 `semantics.ts`、两个 API 路由、`lib/wiki/load.ts`
   对 `lib/agent/*` 的直接 import；加架构守卫（依赖方向）。
3. 合并重复：`editVisibleDoc` 复用 `loadEditableDoc`；`precompute.parseTags` 复用
   `db-mappers.parseStringArray`；`DEDUPE_KINDS` / `DEDUPE_TASK_KINDS` 合成一份；
   提示词数字改为插值常量。
4. 修复 `scope.inboxOnly` 静默失效 + 明确各 kind 适用字段 + 等价性测试；
   重新定义/重命名 `maxDocs` 语义。
5. worker 周期 `catch` 全部补 `logEvent`；`findActiveWikiCompile` 去掉 `take 50` 的 JS 判定。

**验收**：行为与现有测试一致，新增守卫与等价性测试；`grep "@/lib/agent/"` 在
`lib/wiki`、`lib/context`、`lib/mcp`、`app/docs` 中为空（应用入口注册除外）。

### 批 2：状态机与注册表收口 ✅ 已实施 2026-12-24

> 实施结果：`task-machine.ts`（迁移矩阵 + `transitionTask(s)` + `settleReviewedTask` + `markTaskSuperseded`，
> 队列 / 清理 / 签收 / 取消路由 / 重跑全部改走它）；`task-timeline.ts` 承接 `appendTaskEvent`（解环，
> queue 仍 re-export）；`proposal-defs.ts` 表驱动（label/risk/requiresTargetDoc/schema/summarize，
> `LOW_RISK_PROPOSAL_KINDS` 派生）；`TaskDefinition` 扩展 chatPrompt/iconKey/resultCopy/autoFileReport/
> dedupe/schedule，`results`/`chat-prompts`/`reports`/`scheduler`/`task-kind-visual` 全部派生；
> `TASK_KINDS` / `AgentToolName` 迁入 definitions 并把工具名联合类型化；runner 拆为
> `run-context` / `run-policy` / `run-loop` / `run-finalize`，tools 拆为 `tools/{read,finish,propose-doc,propose-meta}`，
> 低风险自动生效收敛到 `low-risk-auto.ts`；`precompute` 补 `never` 穷尽检查。
> 守卫 `verify/agent-batch2.test.ts`。全量 `pnpm verify` 2464 项通过。

1. 新增 `task-machine.ts`，全量迁移走统一入口；收敛 `closeTaskIfReviewed` / `reconcileStuckTasks`。
2. `PROPOSAL_DEFS` 表驱动（labels/risk/requiresTargetDoc/schema/summarize），
   `review.ts` 保留分函数但通过表取 schema 与风险；
   `LOW_RISK_PROPOSAL_KINDS` 从表派生。
3. 扩展 `TaskDefinition`（chatPrompt/iconKey/resultCopy/autoFileReport/dedupe/schedule/precompute 引用），
   把 `results.ts` / `chat-prompts.ts` / `reports.ts` / `cleanup.ts` / `scheduler.ts` 的
   重复映射改为派生；工具名类型化为联合类型。
4. 拆 `runner.ts`（loop/policy/finalize）与 `tools.ts`（read/propose-doc/propose-meta/finish），
   用显式 `RunContext` + `RunLedger` 取代松散 `AgentRunState`；
   低风险自动生效收敛到单一策略函数。

**验收**：新增 kind/proposal kind 的改动只涉及 2 个文件（定义 + 预计算/签收函数）；
状态迁移矩阵单测通过；所有既有 `verify/agent*` 与冒烟保持通过。

### 批 3：运行时健壮性与并发 ✅ 已实施 2026-12-24

> 实施结果：协作式取消（`AgentTask.cancelRequestedAt` + `requestTaskCancel` / `cancelRunningTask`，
> runner 启动与每步前检查后自行退场，已产提案保留；取消路由覆盖 queued / running / awaiting_review）；
> 统一 SQL 抢占（`task-machine.claimNextQueuedTask` 的 `UPDATE … FROM (SELECT … FOR UPDATE SKIP LOCKED)`，
> 删除 `LOOM_AGENT_SKIP_LOCKED` 双路径与 `take: 10` + N+1）；同进程并发 `LOOM_AGENT_CONCURRENCY`
> （默认 1，上限 4）+ 多协程共享 `busyOwners`；去重口径扩到 `awaiting_review`
> （`DEDUPE_TASK_STATUSES` + 迁移重建部分唯一索引）；提案 supersede+create 事务化 + 并发 P2002 重跑一次
> + pending 部分唯一索引；`updateTaskProgress` 按子键合并写；`agent.step` 补 `ms` / `outcome` / `errorClass`；
> 失败原因枚举 `AGENT_FAILURE_REASONS` + `classifyFailure`（`isRetriableFailure` 改为只认 transient）。
> 守卫 `verify/agent-batch3.test.ts`；全量 `pnpm verify` 通过。
>
> **部署注意**：本批含 schema 变更，需执行 `pnpm db:migrate`（或生产 `prisma migrate deploy`）。

1. 协作式取消（循环每步检查取消状态；cancel 路由支持 running，但只置取消标记/终态，
   由 runner 自己退出并写终态）。
2. 同进程并发 `LOOM_AGENT_CONCURRENCY`（默认 1，行为不变）+ 共享 `busyOwners`；
   统一抢占 SQL（去掉双路径）。
3. 提案 supersede+create 事务化 + pending 部分唯一索引；wiki_compile tag 去重索引化；
   评估去重是否覆盖 `awaiting_review`。
4. `output` 统计按子键合并写，避免覆盖；为 `agent.step` 补耗时与错误分类字段，
   为失败原因定义结构化枚举（替换自由字符串前缀约定）。

**验收**：并发 N=2 下同 owner 不并发、不同 owner 可并发；取消 running 任务在一步内停止；
并发签收/并发建提案无双 pending；混合冒烟通过。

### 批 4：评测闭环与扩展（质量与体验）

**4-A 质量闭环 ✅ 已实施 2026-12-24**：`metrics.summarizeKindQuality`（按任务类型聚合签收率 /
被编辑率 / 拒绝原因 Top，复用 `acceptanceRate` 同一口径）+ `quality.loadAgentQuality` 读模型 +
任务台「质量与来源」区新增按任务类型表格（页面不自拼口径）。守卫 `verify/agent-quality.test.ts`。
**4-B 用户偏好注入 ✅ 已实施 2026-12-24**：产出偏好（简报长度 / 语气 / 标签语言 / 是否建议移动）
存 `UserPref(agent).writing`（无迁移）；`preferences/agent-writing.ts` 纯模块（枚举 + 容错解析，客户端/服务端
共用）；`agent/prefs-prompt.ts` 的 `describeWritingPrefs` 只输出与 kind 相关的条目（全默认返回 null）；
runner 读偏好后经 `buildTaskMessages` 注入；设置页「产出偏好」三档下拉 + 移动开关。守卫 `verify/agent-prefs.test.ts`。
**4-C 离线评测脚本 ✅ 已实施 2026-12-24**：`verify/fixtures/agent-golden.input.ts`（体检 / 简报 / 聚类 /
大纲四组固定输入，日期锁定）+ `verify/agent-golden.test.ts`（与 `agent-golden.snap.json` 快照比对，
失败打印首处差异行）；`UPDATE_GOLDEN=1 npx vitest run verify/agent-golden.test.ts` 更新快照。
不调模型、不连库，改提示词 / 预计算 / 聚类口径后可直接看出确定性产物的漂移。
`buildLintReport` / `buildBriefReport` 因此从 precompute 导出（只加 export，不改行为）。

**按 kind 模型配置**：用户拍板暂不做（2026-12-24）。触发条件：出现按 kind 的明显成本 / 质量差异
（如简报用大模型明显浪费、编译用小模型明显不够）再开。

1. 建 per-kind golden 夹具与离线评测脚本（确定性部分可完全离线：预计算输出、骨架结构、
   工具选择轨迹用录制的 provider 响应回放）；把签收率、`editedAtReview`、`rejectReason`
   分 kind 聚合进任务台「质量」区，形成"拒绝原因 → 改提示词 → 对比基线"闭环。
2. 按 kind 配置模型（默认值在 `TaskDefinition`）+ provider 级 fallback 一次。
3. 用户偏好注入（简报长度、标签语言、语气、是否建议移动）——补上优化建议 B3 的遗留项。
4. 自定义定时任务（`AgentSchedule`）——只有用户提出"每周 X 主题周报"真实需求再做。
5. （触发条件出现后再做）断点续跑/检查点：持久化步骤摘要或已产提案的幂等重放，
   避免超时重跑从头读——仅在 `wiki_compile` 重跑成本实测过高时立项。

---

## 七、未来可扩展方向（带触发条件）

| 方向 | 触发条件 | 最小做法 |
| --- | --- | --- |
| 自定义定时任务 | 用户要求固定周期自定义产出 | `AgentSchedule`（owner + kind + goal + scope + 周期 + enabled）+ 调度 tick 读取；复用现有 `scheduler.ts` 模式 |
| 用户偏好注入 | 用户抱怨产出风格不合习惯 | `AgentPrefs` 增字段 + `buildTaskMessages` 末尾注入（不改 system，保前缀缓存） |
| 按 kind 模型路由 / fallback | 成本或失败率数据显示编译太贵/小模型够用 | `TaskDefinition.modelHint` + `resolveAgentModel(kind)`；失败切换一次并记事件 |
| 评测与提示词版本化 | 提示词改动频繁或签收率波动 | golden fixtures + 录制回放 + `promptVersion` 字段；不进数据库也可先放文件 |
| 断点续跑 | `wiki_compile` 超时重跑成本成为主要浪费 | 持久化已读文档摘要/已生成分段；重跑时作为素材注入并跳过重复读取 |
| 多 worker / 多实例 | 单机并发不足或部署多副本 | 统一 `SKIP LOCKED` 抢占 + owner 互斥；再不够再评估 pg-boss |
| 自动生效元数据的撤销 | 用户误用 L0 自动生效 | 复用 `WikiIndexChange` 的审计/撤销模式，为 tag/move 记录可撤销批次 |
| 外部触发任务 | MCP / 自动化脚本要派发任务 | 复用 `createAgentTask` + Token 权限白名单（同 MCP 写工具门控），默认关闭 |
| 步骤级 Tracing | 排障需要看单步耗时/重试链 | `agent.step` 补 `durationMs / errorClass`；后续可平滑接 OpenTelemetry，不引新运行时 |

---

## 八、明确不建议做（与既有红线对齐）

| 不做 | 理由 |
| --- | --- |
| 引入 LangGraph / OpenAI Agents SDK / Temporal / BullMQ+Redis | 单实例自托管不需要第二套模型抽象与部署面；现有表队列 + 有界循环足够 |
| 可视化工作流编辑器 / 多 Agent 协作 / 长期自主 Agent | 越界：自托管安全面、成本与产品定位都不支持 |
| 自动签收 / 绕过提案直接写正文 | 违反核心红线；L0 例外也仅限可逆元数据与固定报告 |
| 为"将来可能用"预埋通用插件 DSL | 按 YAGNI：先把 `TaskDefinition` / `PROPOSAL_DEFS` 做扎实，等第二个非内置任务来源出现再抽象 |
| 把聊天工具与任务工具合并 | 会污染对话工具面，破坏工具子集隔离 |

---

## 九、建议优先级与待确认

**建议先做**：批 1（边界 + scope + 常量，低风险高收益）→ 批 2（状态机 + 注册表）→
批 3（取消 + 并发 + 幂等）→ 批 4（评测闭环）。

**已拍板（2026-12-23）**：

1. `scope.inboxOnly`：体检 / 简报 / 编译**支持过滤**（预计算候选集叠加收件箱过滤；
   wiki_compile 只看收件箱时素材如实说明无候选）；`wiki_organize` 等不适用 kind 显式传
   scope 字段时返回 422（批 1 已实施）。
2. `maxDocs`：保留为**取数上限**，重命名为 `scanLimit`（单一含义，不做运行时文档配额；批 1 已实施）。
3. 任务去重扩大到 `awaiting_review`（手动连点体检/简报复用已有待签收任务，保留 cleanup 兜底）——**批 3 实施**。
4. 支持 running 任务**协作式取消**（取消路由标记 + runner 每步前检查并退出，保留已产提案）——**批 3 实施**。
5. `LOOM_AGENT_SKIP_LOCKED` 双路径在**批 3 收敛**为统一 SQL 抢占（已实施）。
6. 评测基线放在**批 4**（先完成批 1–3 的架构收敛）。
