# Agent 编排优化建议

> 记录日期：2026-12-05。定位：**评审稿（方向建议，未实施）**——对
> `docs/05-对话与Agent/Agent编排方案.md`（A0–A4 已实施）与 `src/lib/agent/*` 现状做一次核对，
> 回答三件事：现在的编排是否合理、哪里与方案有落差、下一步该往哪走。
>
> 状态：**待审查**。本文不改动任何既有拍板；末尾「九、待确认事项」列出需要拍板的选项。
>
> 上位文档：`docs/05-对话与Agent/Agent编排方案.md`（机制与实施记录）、
> `docs/00-总览与理念/项目计划书.md` §5.5 / §八（Agent 定位与优化方向）、
> `docs/00-总览与理念/智库理念与LLM-Wiki融合.md`（三条理念与红线）。

---

## 一、总体判断

**编排机制本身合理，而且克制得对。** 任务（AgentTask）/ 提案（AgentProposal）/
签收（Review）三层，把「AI 不能直改定稿」这条红线落成了可执行的工程结构；
预计算不花 token、工具子集按 kind 隔离、租约回收、先抢占再落库、stale 语义，
都是正确的选择，自托管场景下不引 Redis / Temporal 也符合既有决策。

**真正的问题不在"编排骨架"，而在四件事：**

1. **被看见**——任务台是独立页面，旗舰体验（每日简报）没有出现在用户每天的第一屏；
2. **工具面**——比方案承诺的薄，Agent 不会检索，只会翻目录；
3. **审阅体验**——长文提案看不清、不能改、过期没有出口；
4. **扩展成本**——新增一个任务类型要改 4–5 处硬编码。

这四件事决定了这个能力"能不能被日常用起来"，比继续增加任务类型更重要。

### 1.1 现在做得对的地方（保持不动）

| 设计 | 为什么是对的 |
| --- | --- |
| 提案制：写操作只产生待签收提案 | 爆炸半径 = 一条可拒绝的提案，是对幻觉最有效的防线 |
| 工具子集按 kind 隔离（`TOOLS_BY_KIND`） | 简报任务拿不到 `propose_edit`，防跑偏的关键 |
| 预计算不花 token（`precompute`） | 体检规则、聚类、目录清单都在确定性代码里跑完 |
| 租约收回 + 先抢占再落库 | worker 崩溃可恢复；双击/双标签页签收只生效一次 |
| `baseUpdatedAt` 复验 → stale | 与 PATCH 409 同口径，并发语义正确 |
| `agent.*` 事件族 | 静默路径留痕，签收率可统计 |

这些是地基，本文所有建议都建立在它们之上，不推翻。

---

## 二、现状核对：与方案文档的落差

> 核对范围：`src/lib/agent/*`、`src/app/tasks/*`、`src/components/tasks/*`、
> `prisma/schema.prisma`（AgentTask / AgentProposal）、`src/app/api/agent/*`。

| 短板 | 现状证据 | 影响 |
| --- | --- | --- |
| **对话与任务层没有桥** | 全仓没有 `dispatch_task` 的实现 | 方案里"一句话派任务"未兑现，用户必须离开对话去 `/tasks` 点按钮 |
| **检索工具缺失** | `src/lib/agent/tools.ts` 的 `buildAgentTools` 只构造 `list_docs / read_doc / propose_* / finish_task`；方案 §5.4 承诺的 `search_docs` / `get_related` 未实现 | Agent 只能按更新时间翻页，不能按语义找；custom 任务能力很弱 |
| **`scope.tag` 名存实亡** | `runner.ts` 只在 custom 概况里打印 tag；各 precompute 的 where 都不含 tag | "整理某个标签"实际不生效，模型可能处理全库 |
| **审阅体验单薄** | 只有 `/tasks` 一个页面，无 `/tasks/[id]`；new_doc 仅 200 字预览；edit 的 diff 只截首个变更后 60 行 | 长文提案"看不清就签"，削弱提案制的意义 |
| **无"编辑后接受"** | `review.ts` 的接受路径直接原样落库 | 想微调只能先接受再改，版本抽屉多一条噪音；new_doc 缺中间编辑态 |
| **stale 无出口** | `api/agent/*` 只有 accept / reject / batch-accept / cancel；无重跑接口 | 方案 §15 的"一键基于最新版重跑"未落地，闭环断了 |
| **提案无留存清理** | schema 无 TTL，代码无 cleanup；方案 §7.3 的 30 天保留未实现 | pending / stale / superseded 无限增长，任务台与表都变重 |
| **同 owner 全串行** | `worker.ts` 单循环 + `queue.ts` 同 owner 互斥 | 一个 15 分钟的 `wiki_compile` 会让同用户其他任务干等 |
| **工具型模型是硬前提** | `runner.ts` 中 `model.supportsTools !== true` 直接失败 | 自托管常用的小 Ollama 模型跑不了；而体检报告骨架本可确定性生成 |
| **缺任务详情** | 只有 `/tasks` 列表 | "部分完成"、失败原因、提案归属看不清；审计价值打折 |
| **队列查询 N+1** | `claimNextTask`：take 10 + 每个候选一次 count | 量小时无碍，但没必要 |
| **任务模型字段偏少** | `AgentTask` 无 `attempts / priority / leaseOwner` | 失败即终态，重试只能靠人重建；多 worker 诊断困难 |

---

## 三、编排层优化建议（机制）

按投入产出比排序。

### 3.1 补 `search_docs` / `get_related`

- 复用 `src/lib/retrieval/recall.ts`（混合检索）与 related 链路，让 Agent 从"翻目录"
  升级为"会检索"。
- 理由：这是所有任务类型的公共能力，受益面最大；方案原本就设计了，只是还没实现。

### 3.2 修复 `scope` 语义

- `tag / sinceDays / docIds / folderId` 在所有 precompute 里统一生效。
- 加一条回归断言锁住：给定 scope，预计算候选集必须被收窄。
- 理由：作用域不准，预算与"别碰真实文档"的安全假设都会松动。

### 3.3 `dispatch_task` 落地为对话入口

- 模型识别"整理收件箱 / 体检 / 写简报 / 编译某主题"意图 → 建任务 → 回一句"已派发"。
- 参数只传 kind + 粗粒度 scope；存疑先追问，不猜。
- 理由：把已建成的能力接回用户主路径，是"对话入口"与"任务层"之间最短的一座桥。

### 3.4 审阅体验升级

- 新增 `/tasks/[id]` 任务详情：任务摘要、提案列表、失败原因、"部分完成"的覆盖范围。
- new_doc 支持全文预览；edit 支持全屏 diff；提案按**任务**聚合（现在是跨任务按 kind 混排）。
- **编辑后接受**：new_doc / edit_doc 可"打开为草稿，改完再定稿"。
- `stale` 提供"基于最新版重跑"入口。
- 理由：审阅体验决定提案制是"真把关"还是"闭眼点接受"。

### 3.5 拒绝原因结构化

- 把自由文本换成几类固定原因：内容不准 / 范围过大 / 已手动处理 / 不需要。
- 任务台按 kind 聚合"最近被拒的常见原因"。
- 理由：只有能聚合，才能形成"拒绝原因 → 改提示词 / 改工具面"的闭环，签收率才可操作。

### 3.6 成本与质量指标补齐

- 除签收率，增加"接受时内容是否被改过"（质量真信号）、按 kind + model 的 stale 率、
  平均 token / 耗时。
- `agent.step` 补每步耗时与错误分类（现在只记工具名与累计 token）。

### 3.7 提案留存策略

- 增加轻量清理：stale / superseded / pending 超期归档或删除。
- 挂在调度 tick 里执行，零新依赖；保留期可配（默认 30 天，与方案 §7.3 对齐）。

### 3.8 并发放宽（可选）

- 从"同 owner 串行"放宽为"同文档互斥"，不同文档的任务可并发。
- 前提：先做 3.6 的观测，确认并发不会让提案冲突率上升。单机低负载时可先不做。

---

## 四、产品增值建议（提升可用性与价值）

按对"每天早上打开电脑"这一北极星场景的贴近度排序。

### 4.1 首页「今天」卡片（最高优先）

- 首页直接展示最近一份简报的摘要 + 一键签收，或把「今日上下文」做成常驻区。
- 理由：简报是方案里的旗舰体验，但现在只是任务台里一条待签收提案，可感知性太弱。
  北极星场景不兑现，Agent 的价值就停在"后台工具"。

### 4.2 文档页内联 Agent

- 在文档阅读页直接"体检这篇 / 补双链 / 生成摘要 / 找相关内容"。
- 理由：任务下沉到上下文发生处，符合理念三"关联胜过切换"；也最适合做成高频动作。

### 4.3 归并提案（merge）

- `inbox_triage` 现在"发现重复只提示、不归并"。新增 `merge` 提案类型：
  合并多篇 → 一篇，保留 `sourceDocIds`。
- 理由：重复草稿是真实高频痛点，也是现有工具面里最自然的能力延伸。

### 4.4 自定义定时任务

- 支持"每周一给我一份 X 主题周报"：kind=custom + schedule + scope。
- 前提：custom 目前只读、没有产出落点，需要先支持"产出简报 / 文档提案"。

### 4.5 主题页增量维护

- 源文档变更 → 主题页过期 → 建议增量编译（可复用 `semanticsHash` 的思路）。
- 理由：让 Wiki 层从"一次性编译"变成"持续生长"，对应"体系可生长"目标。

### 4.6 用户偏好注入

- 简报长度、标签语言（中/英）、语气、是否建议移动等，存一份轻量偏好并注入任务提示词。
- 理由：低成本、高感知，让 Agent 从"通用整理"变成"按我的习惯整理"。

---

## 五、架构建议（中长期）

### 5.1 任务定义注册表

- 现状：新增一个 kind 要改 `DEFAULT_GOALS`、`TOOLS_BY_KIND`（`types.ts`）、
  `KIND_GUIDES`（`prompts.ts`）、`runner.ts` 的 `precompute` 分支、`TaskComposer` UI。
- 建议：收敛成一个 `TaskDefinition` 对象（goal / guide / tools / budget /
  precompute / outputSchema / risk），新增任务从"改五个文件"降到"注册一个对象"。
- 理由：与项目"扩展优先"的基调一致，也是后续加任务类型的前置条件。

### 5.2 执行流水线：确定性步骤 + LLM 步骤

- `lint.ts` 已经把体检结果算完，报告骨架完全可以确定性生成，LLM 只写总评与建议；
  简报空态同理。
- 好处：降低失败面、支持无工具模型、成本可控。本质是把"预计算"的思路贯彻到底。

### 5.3 轻量信号层

- 把"打开任务台现算"升级为在写路径产生 signal（inbox 达阈值、共享文档有新评论、
  主题页过期、提案积压），首页 / 任务台消费。
- 约束：零新依赖，不引 Redis，不做成工作流引擎。

### 5.4 多实例就绪

- `claimNextTask` 预留 `FOR UPDATE SKIP LOCKED` 开关；提案应用因"先抢占"已幂等，无需改。
- 等出现多实例需求再切换，不提前做。

### 5.5 数据模型小补

- `attempts`（自动重试一次成本抖动）、`priority`（简报优先于编译）、
  `leaseOwner`（多 worker 诊断）。
- 单机暂时用不上，但加字段成本极低，避免将来迁移。

---

## 六、优先级建议

| 批次 | 内容 | 判断依据 |
| --- | --- | --- |
| **P0** | 首页「今天」卡 · `dispatch_task` · `search_docs/get_related` · 修复 `scope.tag` · 提案清理 | 低成本、直接提升可感知性；都是现有能力的"接出来" |
| **P1** | 任务详情页 · 编辑后接受 · stale 重跑 · 结构化拒绝原因 · 质量指标 | 审阅与质量闭环，决定提案制是否真正有效 |
| **P2** | merge 提案 · 文档页内联 Agent · 自定义定时任务 · 主题页增量编译 | 能力扩展，建立在 P0/P1 的可用性之上 |
| **P3** | 任务注册表 · 确定性/LLM 流水线 · 信号层 · 多实例开关 | 架构演进，等任务类型增多后再做收益最大 |

> 不建议跳步：P2 的能力扩展只有在 P0 的入口与 P1 的审阅做好之后才有意义，
> 否则"能做的事更多，但用户看不到、也审不过来"。

---

## 七、明确不建议做（与既有拍板一致）

| 不做 | 理由 |
| --- | --- |
| 可视化工作流编辑器（n8n / Dify 式节点图） | 编排第一形态是"任务模板 + 参数槽"，模板不够用之前不建 DSL |
| 多 Agent 协作 / 长期自主运行 | 自托管安全面与成本不可控；Loom 的 Agent 只操作知识库 |
| 自动签收 / AI 直接改定稿 | 违反核心红线，提案制不能绕过 |
| 图数据库 / Mem0 / Graphiti | 只借鉴机制，不引依赖 |
| BullMQ + Redis / Temporal | 单实例自托管用不上，引入即多一套部署面 |

---

## 八、与既有决策的对齐

| 既有拍板 | 本文如何遵守 |
| --- | --- |
| Agent 只能产提案，不能直接改定稿 | 所有建议都在提案制之内；"编辑后接受"仍是人签收 |
| 新功能先过三条理念 | 「今天」卡兑现旗舰体验；内联 Agent 服从"关联胜过切换"；提案展示优先于人 |
| 不引新依赖 | P0–P3 全部复用现有能力，不加运行时 |
| 触发条件未到不提前做 | 多实例、并发放宽、信号层均标注触发条件 |
| 派生数据在写入点一起算 | 提案应用继续复用既有写路径与派生逻辑 |

---

## 九、待确认事项（审查用）

1. **优先级是否认同**：P0 里"首页今天卡 / dispatch_task / search_docs / scope 修复 / 清理"
   是否就是下一批要动的东西，还是有更靠前的？
2. **审阅形态**：`/tasks/[id]` 独立详情页，还是把提案展开成抽屉（少一个页面）？
3. **编辑后接受**：是否接受"new_doc / edit_doc 先开成草稿再定稿"这种中间态？
   它会增加一条与"Inbox 草稿"的边界规则。
4. **merge 提案**：归并多篇草稿是新增 kind，还是作为 `inbox_triage` 的强化
   （不新增提案类型，直接产 merge 提案的一种）？
5. **custom 任务的定位**：继续只读，还是允许它产出提案 / 简报（为了自定义定时任务）？
6. **任务注册表**：是否同意把 kind 元数据收敛成注册表结构（改动面较大，但一次到位）？
7. **清理策略**：提案默认保留期 30 天是否符合预期？过期是删除还是归档？

---

## 十、实施进度（截至 2026-12-06）

> 按「分批提交、最后统一审查」执行。每批均通过 `npx tsc --noEmit` 与相关 vitest；
> `pnpm verify` 全量 1379+ 通过，仅 `verify/observability.test.ts` 的 pino-pretty 用例
> 偶发受 worker 资源竞争影响（单跑通过），非本次改动引入。

### 已完成

| 批次 | 提交 | 内容 |
| --- | --- | --- |
| **B0 地基** | `refactor(agent): B0 ...` | 任务定义注册表 `definitions.ts`（label/目标/玩法/工具/预算/卡片收敛一处）；`search_docs` / `get_related` 工具（抽出 `documents/related.ts` 复用）；`scope.ts` 让 tag/folderId/docIds/sinceDays 在所有 precompute 生效；`cleanup.ts` 提案留存清理挂 worker 低频巡检；precompute 从 runner 抽出；注册表/作用域回归测试 |
| **B1 入口** | `feat(agent): B1 ...` | `dispatch_task` 聊天工具（服务端注册，不进任务工具面）；`/today` 登录首页（今日上下文 + 待签收 + 建议动作 + 库状态）；左轨「今天」入口；`QuickDispatch` |
| **B2 审阅与质量** | `feat(agent): B2 ...` | 就地编辑后接受（new_doc/edit_doc，记录 `editedAtReview`）；new_doc 全文 / edit 完整 diff；`/tasks/[id]` 任务详情；`/tasks` 任务优先工作台 + 按任务分组；结构化拒绝原因 `rejectReason`；近 30 天质量指标；stale 一键重跑 + 失效提案清理；`AgentProposal` 增量字段（已用 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` 落地，未执行会丢 pgvector 列的 `db push`） |
| **B3 能力扩展** | `feat(agent): B3 ...` | merge 提案端到端（`propose_merge` / 签收 / 审阅展示，保留来源不删原文）；custom 允许产出提案；文档页内联 Agent（体检这篇/补双链/生成摘要）；`/tasks` 主题页过期信号（来源比主题页新 → 建议重编译） |
| **B4 架构收尾** | `feat(agent): B4 ...` | 确定性+LLM 流水线（lint/简报骨架由代码生成，无工具模型直接落提案）；轻量信号层 `signals.ts`（收件箱/提案积压/主题页过期/未读评论，`/today` 与 `/tasks` 共用）；`claimNextTask` 多实例 `FOR UPDATE SKIP LOCKED` 开关（`LOOM_AGENT_SKIP_LOCKED=1`，默认关）；`AgentTask` 增 `attempts` / `priority` / `leaseOwner`（`prisma/sql/agent-task-b4.sql` 增量列；瞬时故障自动重试一次，优先级排序） |

### 待完成（下次继续）

**B3 中暂缓的两项**

1. **custom 定时任务**：当前 `scheduler.ts` 只支持 `daily_brief` / `lint_audit` 两种固定周期；要做"每周一给我 X 主题周报"需要新增 `AgentSchedule` 模型（ownerId + kind + goal + scope + cron/周期 + enabled）+ 任务台配置 UI + 调度 tick 读取。工作量与 B2 相当，未在本次硬塞。
2. **用户偏好注入**：简报长度、标签语言、语气、是否建议移动等偏好需要持久化（表或现有 settings）并注入任务提示词；需要一个最小设置入口。

### 实现口径备忘（续做时遵守）

- 新增任务类型：只在 `definitions.ts` 注册一个对象 + 在 `precompute.ts` 补一条分支。
- 新增提案类型：`types.ts` 的 `PROPOSAL_KINDS` + `proposals.ts` 的 schema/parse + `review.ts` 签收分支 + `views.ts` 审阅视图 + `ProposalReview` 渲染。
- DB 增量字段：**不要** `pnpm db:push`（会尝试删除 pgvector 列 `embeddingVec`），用 `prisma db execute` 执行 `ADD COLUMN IF NOT EXISTS`，再 `db:generate`。B4 的字段见 `prisma/sql/agent-task-b4.sql`。
- 抢占统一为单条原子 SQL（`FOR UPDATE SKIP LOCKED` + 忙集排除，见 `task-machine.claimNextQueuedTask`，批 3 起无双路径）；瞬时故障（timeout / provider_error）自动重试一次，上限见 `types.ts` 的 `MAX_ATTEMPTS`。
- 提交时显式 `git add` 本批文件；仓库有 3 个「幽灵 M」（`globals.css`、`blocknote-serialize.ts`、`doc-comments.test.ts`）不要提交。
