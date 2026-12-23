# Agent 任务预算与上下文治理方案

> 状态：已实施（2026-12-23 评审通过，P0–P3 已落地；P4 按需触发，长期演进见 §九）。记录日期：2026-12-23。
> 定位：把 Agent 任务从「累计 token 硬失败」升级为「**步数护栏 + 软预算 + 优雅收尾 + 上下文治理**」，
> 解决库越用越大后 `budget_tokens` 频繁失败、产出已落库任务却显示失败的问题。
>
> 上位文档：`docs/05-对话与Agent/Agent编排方案.md`（任务 / 提案 / 签收与 A0–A4 机制）、
> `docs/05-对话与Agent/任务对话与对话内任务交互方案.md`（任务卡与状态同步）、
> `docs/06-工程与基础设施/可观测性方案.md`（`agent.*` 事件族与 Sink）。
>
> 关联现状：2026-12-23 已先做止血修复（`dd6e6ae` / `c212985`）：
> `lint_audit` 默认上限 60k → 200k；重跑不再继承旧任务行里的旧预算；
> 固定报告已入库时预算 / 超时 / 失败按「部分完成」软着陆并把 `output.deliverableDocId` 作为产出；
> 任务状态同步收口到统一失效函数。**本方案是在此之上的系统性治理，不推翻这些修复。**

---

## 一、问题：现在为什么容易出现 `budget_tokens`

### 1.1 三个概念被混成了一个阈值

| 概念 | 衡量什么 | 合理护栏 | 现状 |
| --- | --- | --- | --- |
| 上下文窗口 | 单步输入能否塞进模型 | 单步输入上限 + 压缩 / 裁剪 | 仅靠 `read_doc` 截断，没有水位管理 |
| 循环护栏 | Agent 会不会空转 | `maxSteps`（确定性） | 已有 `maxSteps` |
| 成本预算 | 整次任务累计花多少 token | 软预算 + 真实计费口径 | `stats.tokens` 累计后直接硬失败 |

### 1.2 累计口径的数学性质

`runner` 每一步都会把完整前缀重新发给模型：系统提示 + 工具 schema + 预计算素材 + 历史工具结果。
因此：

```
累计 tokens ≈ Σ(第 i 步输入上下文 + 第 i 步输出)
```

- 上下文随步数增长，累计增长接近**平方**；
- 一条 `read_doc mode=full`（上限 20,000 字符，约 1 万多 token）发生在第 1 步，
  会在后续每一步被重复计费，越早读越贵；
- 体检任务 12 步的基础上下文就接近 100k（每步约 7–8k），旧的 60k 预算
  **结构上只够 4 步左右**，不是模型"用得多"。

实测证据（2026-12-23 本地库，26 篇文档、64 项体检问题、报告骨架 7,264 字符）：

| 任务 | 步数 | 累计 tokens | 预算 | 结果 |
| --- | --- | --- | --- | --- |
| 旧体检任务 `cmy01e35o…` | 4 | 78,157 | 60k | `failed / budget_tokens`，零产出 |
| 重跑任务 `cmy0231o…`（重跑仍继承旧 60k） | 3 | 77,936 | 60k | 报告自动入库，但任务 `failed` |

结论：**库越用越大 → 骨架与问题清单变长、单步基础输入变大、模型更容易想读全文，
累计 token 必然越来越快撞线**。只把 60k 调成 200k 只是把线往后挪，不是机制修复。

### 1.3 连带缺陷

| 缺陷 | 表现 | 影响 |
| --- | --- | --- |
| 无缓存折算 | provider 只取 `prompt_tokens / completion_tokens`，忽略缓存命中 token | 重复前缀按全价计费与计数，低估缓存收益 |
| 预算检查滞后 | 一步结束才比对上限，模型不知道剩余预算 | 没有收尾机会，整次任务白跑 |
| 无单步输出限额 | 未按步限制 `max_tokens` | 单步可能输出过长 |
| 无上下文治理 | 历史 `read_doc` 全文永久留在上下文里 | 重复读取、无效信息持续推高成本 |
| 其他 kind 预算同样偏紧 | `wiki_compile 150k/24 步`、`daily_brief 80k/12 步`、`custom 60k/10 步` | 同一结构问题，只是还没撞上 |

---

## 二、开源实践对照

> 只借鉴模式，**不引入重型 Agent 框架**：Loom 是 Next.js 单体 + PostgreSQL + 内嵌 worker，
> 无 Redis / 外部队列；引入 LangGraph / Temporal 等会新增运行时与部署面，收益不匹配（B1/B2/B3）。

| 项目 / 文档 | 关键机制 | 对 Loom 的启示 |
| --- | --- | --- |
| Claude Agent SDK / Claude Code | `max_turns`、`max_budget_usd`、自动压缩上下文（auto-compact）、prompt caching（缓存断点） | 循环护栏用步数；成本预算按金额 / 真实计费；上下文可压缩；缓存是常规能力 |
| Anthropic《Effective context engineering for AI agents》 | context compaction、structured note-taking、sub-agent context isolation | 历史工具结果可替换为摘要 / 便签；大任务可拆子上下文隔离 |
| OpenAI Agents SDK | `max_turns`、单次调用 `max_tokens`、usage 统计、guardrails、sessions | 预算用于决策与统计，不默认以累计 token 硬失败；单步输出有上限 |
| LangGraph / LangChain | `recursion_limit`、summarization node、checkpoint、usage callback | 摘要节点放在步与步之间；预算与步数分离；状态可恢复 |
| AutoGPT / BabyAGI 类 | 每步 token 限额 + 摘要记忆 + 总预算软停止 | 超限时先总结再停，而不是直接报错丢弃产出 |
| DeepSeek Context Caching / OpenAI Prompt Caching | 稳定前缀自动 / 显式命中，usage 返回缓存命中量 | 系统提示、工具 schema、骨架保持稳定顺序；usage 要拆出 cached tokens |

**候选开源库评估**

| 候选 | 结论 | 理由 |
| --- | --- | --- |
| `js-tiktoken` / `gpt-tokenizer`（本地 token 估算） | 可选，仅在需要步前预判时引入 | 离线、体积小；但不同供应商分词器有差异，**计费仍以 provider usage 为准**，本地估算只用于压缩触发与预算预判 |
| LangGraph / Temporal / Agno 等 Agent 框架 | 不引入 | 运行时与状态层改造远大于收益；现有 `runner + PostgreSQL 租约` 已满足可靠性要求 |
| 独立 prompt-cache 库 | 不引入 | 缓存由 provider 提供，Loom 只需做好前缀稳定性与 usage 透传 |

---

## 三、目标与非目标

**目标**

1. 任务不再因预算在「已有主产出」时被判失败；超限可预期、可收尾、可解释；
2. 单次任务的累计 token 成本随步数可控增长，长任务 / 大库不再线性放大重复上下文；
3. 预算口径与真实计费一致（拆分原始 / 缓存 / 输出），可观测、可校准；
4. 所有任务状态与「部分完成」语义在各入口保持一致。

**非目标**

- 不改变 Agent 红线（永不直接改定稿文档，只产提案；固定报告仅自动落成新文档）；
- 不引入外部队列 / Redis / 通用 Agent 编排框架；
- 不追求精确到 token 的本地计费，provider usage 为唯一账本；
- 不做自动重试预算耗尽任务（交由用户重跑，重跑已取当前默认预算）。

---

## 四、设计方案

### 4.1 四类预算各司其职

在 `DEFAULT_BUDGETS` 中把预算拆成四个维度（均可按 kind 覆盖）：

| 字段 | 含义 | 默认策略 | 超限行为 |
| --- | --- | --- | --- |
| `maxSteps` | 最多 LLM 回合数 | 现有值 | 硬停止（已有） |
| `maxContextTokens` | 单步输入上下文水位 | 按 kind 设（如 24k） | 步前触发上下文压缩 / 裁剪；仍超则提前收尾 |
| `maxCompletionTokens` | 单步输出上限 | 如 4096–8192 | 透传 provider 的 `max_tokens` |
| `maxTokens` | 累计**等效计费** token 预算 | 按校准公式给 | **软阈值**：预警 → 强制收尾 → 仍超才终止 |

> 语义命名建议在 UI / 文档统一写「累计计费 token 预算」，不再把 `maxTokens` 说成"上下文上限"。

### 4.2 计费口径：原始与缓存分开记

`TaskStats` 扩展为（保留现有 `steps/tokens/ms` 兼容）：

```ts
interface TaskStats {
  steps: number;
  tokens: number;        // 兼容字段 = billableTokens
  inputTokens: number;
  cachedTokens: number;  // 命中 prompt cache 的输入
  outputTokens: number;
  billableTokens: number; // = (inputTokens - cachedTokens) + cachedTokens * cacheWeight + outputTokens
  ms: number;
}
```

- `cacheWeight` 统一取 `0.25`（拍板 ①），配置结构预留按 `providerId` 覆盖；
  无缓存信息时 `cachedTokens = 0`，退化为全价；
- 适配层解析各供应商缓存字段：OpenAI 兼容 `prompt_tokens_details.cached_tokens`、
  DeepSeek `prompt_cache_hit_tokens`、Anthropic `cache_read_input_tokens`
  （Anthropic 的缓存命中量在 `message_start` 帧，适配层需跨帧合并后在收尾帧统一透传，
  不能只看 `message_delta`）；`StreamChunk.usage` 增加可选 `cachedTokens`；
- 每步记录 `agent.step.usage` 事件（只记结构：`input/output/cached/billable`），用于校准预算而非只看总量。

### 4.3 软预算：分档提示 + 强制收尾

在每次调用模型**之前**检查预算水位（而不是一步跑完才发现）：

| 水位 | 触发动作 |
| --- | --- |
| < 70% | 正常执行 |
| ≥ 70% | 下一步起在提示中注入「剩余预算 + 尽快收尾」提示（不打断当前步） |
| ≥ 85% | 进入 **wrap-up 模式**：注入强制收尾指令，禁用高消耗工具（如 `read_doc mode=full`），优先保证主产出落库并 `finish_task` |
| ≥ 95% 或剩余预算不足一次最小收尾 | **不再发起普通步**：直接走确定性结算 `finishPartial` |

实现要点：

- `runner` 维护 `budgetState = computeBudgetState(stats, budget, kind)` 纯函数，便于单测；
- 收尾预留：进入 wrap-up 前预留一次收尾调用（如 `max(2k, 5% 预算)`），避免"刚要收尾又超线"；
- 若 provider 支持 `tool_choice`，wrap-up 步可仅暴露 `finish_task` 与 `propose_new_doc`；不支持则靠提示与工具层拦截；
- 预算耗尽 / 超时 / 上游失败统一走一个 `finalizeTask(reason)`：
  1. 有固定报告已入库（`state.deliverable`）或有 pending 提案 → **部分完成**收场；
  2. 有已落库但已签收的提案 → `done`；
  3. 完全零产出 → `failed` + reason；
- 不把"部分完成"伪装成完整完成：`TaskOutput` 增加结构化 `partialReason?: string`，UI 用独立标签「部分完成」展示，
  状态仍复用 `done` / `awaiting_review` 两档，不新增状态枚举。

### 4.4 优雅收尾的确定性与顺序

1. **主产出优先**：`lint_audit` / `daily_brief` 第一步先落固定报告（已在指引中；保留为硬约束），
   后续步骤再做可选的提案；
2. **确定性收尾兜底**：即使模型不配合，固定报告骨架本身已是完整报告，`finishPartial` 不依赖再调一次模型；
3. **重跑语义不变**：预算耗尽不自动重试（避免成本失控）；用户重跑使用当前默认预算；
4. **事件留痕**：`agent.budget.warn`、`agent.budget.soft_limit`、`agent.task.partial` 记录 `kind/reason/step/tokens/remaining`。

### 4.5 上下文治理：三层降耗

#### 第一层：工具层硬约束（确定性，零 LLM 成本）

- **同一任务内读取去重**：`read_doc mode=full` 同 `docId` 只返回一次正文；再次请求返回
  「本任务已读过该文档，见上文 / 如需定位请传 offset」，不重复塞入 20k 字符；
  去重与 `offset` 续读兼容：按 `docId` 记录已返回区间，**重复区间**返回桩摘要，
  **新 `offset`** 继续返回并计入配额；
- **全文读取配额**：每任务最多 `maxFullReadDocs`（建议 2）与 `maxFullReadChars`（建议 30k）；
  超限由工具层直接拒绝并说明原因（提示词里已经写了规则，但预算护栏必须在代码层兜底）；
- **截断可控**：`read_doc` 保持 `offset / maxChars` 续读，避免无边界输出；
- **wrap-up 模式**：由 `runner` 通过工具闭包态开关下发，`read_doc mode=full` 直接拒绝并返回剩余预算。

#### 第二层：步间上下文裁剪（确定性压缩）

在步入模型前，若估算输入超过 `maxContextTokens` 的 60%：

- 估算口径（拍板 ②）：**轻量字符估算纯函数**（中文按约 1 字 ≈ 1 token、ASCII 按约 4 字符 ≈ 1 token），
  只用于触发裁剪与水位预判，**计费仍以 provider usage 为准**，不引入 `js-tiktoken`；
- 将较早的 `read_doc` 全文结果替换为一行桩摘要：`[已读《标题》(docId)，全文已省略]`；
- 规则：**保留最近 K 条工具结果**与**任何仍需用于 `propose_edit` 的最近全文**；
  已产生对应提案的文档全文可优先省略；
- 不裁剪系统提示、当前任务指令、最新用户消息、固定报告骨架；
- **安全兜底**：若「系统提示 + 工具 schema + 预计算素材」本身已超过 `maxContextTokens`，
  不裁剪基础前缀（不能裁掉体检骨架 / 简报素材），跳过本轮裁剪并记录事件；
- 记录 `agent.context.pruned`（省略条数 / 估算节省 token）。

#### 第三层：摘要整理（可选的 LLM 压缩）

- 仅当确定性裁剪后仍超阈值，或步数 > 某阈值（如 8 步）时触发一次摘要：
  用一个便宜模型把压缩掉的历史整理成结构化便签（已完成 / 读过的文档 / 待处理 / 已建提案 id）；
- 摘要结果写入 `AgentRunState.notes`，后续步替换历史片段；总摘要次数上限（如 2 次）；
- 记录 `agent.context.compacted`（步号、压缩前后估算 token）；
- 预留触发条件：等 P2 观测数据证明确定性裁剪不够时再启用，不提前做（B4）。

### 4.6 提示缓存友好

- 固定前缀顺序：`system`（角色 + kind 指引）→ 工具 schema（稳定顺序）→ 预计算素材（任务内稳定）；
  易变内容（步数、剩余预算提示）放最后一条 user / tool 消息，避免破坏前缀缓存；
- 同一任务内不要在中途改变 system 文案格式（例如把预算提醒插到 system 里），否则缓存全失效；
- 适配层透传缓存 usage；预算用 `billableTokens` 计算，让缓存真实反映在剩余预算里。

### 4.7 任务类型预算校准

用统一公式校准，不再拍脑袋：

```
预算基线 ≈ maxSteps × 单步基础上下文（system + 工具 schema + 骨架）
         + 计划读取量（全文配额 × 单篇折扣价）
         + 收尾预留
```

| kind | maxSteps | `maxContextTokens` | `maxCompletionTokens` | `maxTokens` | 说明 |
| --- | --- | --- | --- | --- | --- |
| `lint_audit` | 12 | 24k | 8k | 200k | 固定报告优先；全文最多 2 篇 |
| `daily_brief` | 12 | 20k | 6k | 150k | 固定简报，读取量小 |
| `inbox_triage` | 10 | 20k | 4k | 120k | 元数据为主，少读全文 |
| `wiki_compile` | 24 | 24k | 8k | 200k | 长任务，依赖压缩 + 提案软着陆 |
| `custom` | 10 | 20k | 4k | 100k | 用户自定义，按需 |
| `wiki_organize` | 12 | 20k | 6k | 100k | 索引素材全量给出，判断为主 |

> 以上为拍板 ③ 的落地初稿（P3 按 P0 真实 `agent.step.usage` 分布微调）；新增任务类型必须填齐
> 预算四项 + 两个水位上限，并有测试校验下限。

### 4.8 数据与接口影响

- `TaskStats` / `TaskOutput` 新增字段均落 `AgentTask.output` JSON（**无需数据库迁移**）；
- `AgentTaskEvent` 复用现有事件表，新增事件类型不改变枚举约束（如列类型为 String）；
- `status` 接口与任务板返回 `partialReason`（可选）、`deliverableDocId`（已有），UI 据此显示「部分完成」标签与产出链接；
- `read_doc` 工具签名不变，配额/去重为服务端行为，结果文本说明原因即可。

---

## 五、分批实施计划

| 批次 | 内容 | 改动面 | 状态 |
| --- | --- | --- | --- |
| **P0 观测与口径** | `TaskStats` 拆 input/cached/output/billable；适配层解析缓存字段；每步 `agent.step.usage` 事件；纯函数 `computeBudgetState` 与单测 | `src/lib/llm/*`、`src/lib/agent/budget.ts`、`runner.ts`、`types.ts`、`observability` | ✅ 已实施 |
| **P1 软预算与收尾** | 70/85/95 分档提示与 wrap-up；预留收尾；`finalizeTask` 统一收口；`partialReason` 结构化；收尾步禁用高消耗工具；四处 UI 徽章 | `runner.ts`、`tools.ts`、`types.ts`、`results.ts`、任务详情 / 任务卡 / 工作台 / 右栏 | ✅ 已实施 |
| **P2 上下文治理** | `read_doc` 同任务去重 + 全文配额；步间确定性裁剪（桩摘要/保留最近 K 条）；`agent.context.pruned`；压缩触发估算；预算字段落地 | `tools.ts`、`runner.ts`（步前裁剪）、`context.ts`、`definitions.ts`、`queue.ts` | ✅ 已实施 |
| **P3 缓存与校准** | 固定前缀稳定性检查与适配层缓存校验；按 §4.7 校准各 kind 预算表；预算下限守卫；文档 / 索引同步 | `definitions.ts`、`verify/agent.test.ts`、`AGENTS.md`、`docs/README.md` | ✅ 已实施 |
| **P4（按需触发）** | LLM 摘要压缩 / 大任务子上下文隔离 | `runner.ts` + 一个新的摘要 prompt | 暂缓（触发条件未满足） |

---

## 六、风险与对策

| 风险 | 对策 |
| --- | --- |
| 裁剪把写 `propose_edit` 所需的正文删掉 | 保留最近读取 / 未提案文档的最近全文；再次请求可续读；裁剪只动较早且已无引用的结果 |
| 模型忽略预算提醒仍调高消耗工具 | wrap-up 模式下工具层直接拒绝 `read_doc mode=full`，并返回剩余预算 |
| 各供应商 usage / 缓存字段不一致 | 适配层归一化；缺失时 `cachedTokens = 0` 退化全价，不阻塞 |
| 预算数值仍不准 | P0 先采真实数据再校准；预留收尾余量；软阈值允许降级而非直接失败 |
| 「部分完成」被误读为全部完成 | `partialReason` 结构化 + UI 明确标签；summary 写清已完成与未完成部分 |
| 引入新依赖 | 仅评估 `js-tiktoken` 作为可选估算，不引入 Agent 框架；若引入按《依赖清单与引入标准》登记 |

---

## 七、验收标准

1. 对当前 26+ 篇文档跑 `lint_audit`：固定报告先落库；即使后续 proposer 阶段提前终止，任务状态为 `done`（或 `awaiting_review`）并在任务卡 / 详情 / 工作台 / 右栏显示「部分完成」与报告入口；
2. 预设低预算的自动化测试用例（mock provider usage）覆盖：未超线、70% 提醒、85% wrap-up、95% 直接收尾、零产出失败；
3. 连续读取同一文档两次，上下文不重复膨胀；超出全文配额时工具层给出明确拒绝原因；
4. `agent.step.usage` 与 `agent.task.partial` / `agent.budget.*` 事件可在日志中检索，支持按 kind 统计；
5. 所有任务类型预算表齐全，新增 kind 若缺预算或低于基线会在单测中失败。

---

## 八、拍板结论（2026-12-23 已确认）

1. **缓存折算**：统一 `cacheWeight = 0.25`，配置结构预留按 `providerId` 覆盖，P3 按实测数据再调；
2. **步前估算**：轻量字符估算纯函数 + provider usage 校准，不引入 `js-tiktoken`；
3. **预算默认值**：按 §4.7 表落定（含补上的 `wiki_organize` 100k / 20k 水位），守卫测试锁下限；
4. **部分完成展示**：任务卡 / 任务详情 / 工作台 / 右栏**统一徽章**，结构化 `partialReason` 与产出链接并列展示。

---

## 九、长期演进与预留（Redis / Agent 框架）

> 结论：**当前不引入 Redis 与通用 Agent 框架**；本方案所有新增能力保持「可替换边界」，
> 等触发条件出现再迁移。不在本轮为假想需求预建抽象层（B4）。

| 方向 | 当前做法 | 触发迁移的条件 | 本轮预留的边界 |
| --- | --- | --- | --- |
| 外部队列 / Redis | PostgreSQL 任务表 + 租约 + `LISTEN/NOTIFY` 唤醒 | 多实例 worker 需要分布式锁 / 跨进程限流 / 事件量超出单库轮询；或定时调度与去重需要跨实例一致 | 租约与队列判定收敛在 `src/lib/agent/queue.ts` + `types.ts` 纯函数，替换存储只改这一层 |
| 事件总线 | `observability.ts` 单行 JSON + Sink | 需要实时推送 / 多消费者 / 跨服务订阅 | 所有 `agent.*` 事件经 `logEvent` 出口，换后端只改 Sink 不碰调用点 |
| Agent 框架（LangGraph / Temporal 等） | `runner` 显式循环 + 纯函数预算/裁剪模块 | 需要长时多分支可恢复工作流、子 Agent 上下文隔离成为常态、跨任务共享状态机 | `AgentRunState` 与 `TaskStats` 保持 JSON 可序列化；预算状态与裁剪规则做成纯函数，未来可直接映射为图节点状态 |
| 本地 token 估算库 | 字符估算纯函数（`budget.ts`） | 实测估算偏差导致裁剪误触发率明显偏高 | 估算函数独立导出，可替换为 `js-tiktoken` 而不改 runner |

> 迁移时按《依赖清单与引入标准》登记；任何迁移不得破坏「Agent 永不直接改定稿文档」红线。

---

## 十、实施记录（2026-12-23）

- **P0**：新增纯函数模块 `src/lib/agent/budget.ts`（`estimateTokens` / `billableTokens` /
  `applyStepUsage` / `computeBudgetState` / `buildBudgetNotice`）；`StreamChunk.usage` 增加
  `cachedTokens`，OpenAI 兼容层解析 `prompt_tokens_details.cached_tokens` 与
  `prompt_cache_hit_tokens`，Anthropic 跨 `message_start` / `message_delta` 合并输入与缓存命中；
  runner 每步落 `agent.step.usage`（step 级 input/cached/output/billable + total）；
  `TaskStats.tokens` 保持 = `billableTokens` 兼容编译每日上限等旧消费端。
- **P1**：runner 在每次调模型前用 `computeBudgetState` 判水位（70% 提醒 / 85% wrap-up / 95% 或
  不足收尾预留直接结算），提醒以 **user 消息追加在尾部**（不改 system，保前缀缓存）；
  wrap-up 时 `state.wrapUp = true`，`read_doc mode=full` 在工具层被拒绝；
  `finalize(reason)` 统一收口（任何 kind 有 deliverable 或提案即软着陆，零产出仍 failed）；
  `TaskOutput.partialReason` 经 `status` 接口 / task-board / 任务详情 / 对话任务卡 / 右栏透传，
  四处统一渲染「部分完成」徽章。
- **P2**：新增 `src/lib/agent/context.ts`（`planFullRead` 区间去重 + 篇数 2 / 字符 30k 配额；
  `pruneFullReadResults` 在估算上下文超 `maxContextTokens * 60%` 时把较早全文结果换桩摘要，
  保留最近 2 条与基础前缀；前缀本身超水位时跳过并留痕）；runner 接入步前裁剪与
  `agent.context.pruned` 事件；`streamChat` 透传 `maxCompletionTokens`；
  `TaskBudget` 增加 `maxContextTokens` / `maxCompletionTokens`（`queue.ts` 落库、`parseBudget` 兼容）。
- **P3**：六类 kind 预算按 §4.7 表落定（含 `wiki_organize` 100k/20k）；`verify/agent.test.ts`
  增加预算下限守卫、适配层缓存字段归一化断言、前缀稳定性断言与 `parseBudget` 新字段覆盖用例；
  `Agent编排方案.md`、`AGENTS.md` §10、`docs/README.md` 同步状态与预算表。
- **未做 / 按需**：P4（LLM 摘要压缩 / 子上下文隔离）保持按需触发，未提前引入；
  §九 的 Redis / Agent 框架迁移仅为预留边界声明，本轮无新增依赖、无数据库迁移。
