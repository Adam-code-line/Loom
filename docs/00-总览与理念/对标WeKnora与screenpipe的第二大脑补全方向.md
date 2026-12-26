# 对标 WeKnora、screenpipe 与第二大脑方法论的补全与重构方向

> 状态：**进行中**（批 0「A1 检索评测闭环」、批 1「R1 检索链收口」、批 2「A2 重排 + A3 片段引用」、
> 批 3「A4 体检闭环」、批 4「R2 来源关系表 + A5 文件解析」、批 5「A7 记忆即文档 + A8 自定义任务模板与任务级作用域」、
> 批 6「A6 RSS 订阅 + 检索/编译 trace」已实施 2026-12-24；八条建议全部落地）
>
> 调研日期：2026-12-24。对标对象：`Tencent/WeKnora` v0.9.1（MIT）、`screenpipe`（source-available）、
> Karpathy LLM Wiki（第二大脑）方法论。
> 上位文档：`docs/00-总览与理念/智库理念与LLM-Wiki融合.md`（三理念 + LLM Wiki 已内化部分）、
> `docs/00-总览与理念/第二大脑能力补全方案.md`（F1–F4）、`docs/05-对话与Agent/Agent编排方案.md`（提案红线）。
> 读法：§一只看结论；§二–§三是外部事实，可跳过；§四–§七是建议与分批；动手前先看 §九 待拍板。

---

## 一、结论先行

**三句话**

1. 两个项目没有推翻 Loom 的方向，反而验证了它——WeKnora 的「同一知识库上 RAG / Agent / Wiki 三模式」，
   与 Loom 的「对话 / 任务 / 主题页」是同一个产品判断，只是它选择了企业多租户平台形态。
2. Loom 真正的差距不在功能清单，而在四处**基础能力缺口**：没有检索质量度量、没有重排、
   体检只有报告没有闭环、摄入只能吃网页与文本。
3. 所以下一步不是再堆功能，而是"先度量、再收口、再自愈"——符合 B1（业务目标先于技术）与 B4（增量克制）。

**一句话业务目标（B1）**：让"知识库越用越准"这件事从口号变成可测量、可自愈的工程能力，
使 Loom 在"单人 / 小团队的第二大脑"这个定位上，做到开源项目做不到的闭环质量。

**建议优先级（详见 §五 / §七）**

| # | 建议 | 解决的问题 | 优先级 | 成本 | 性质 |
| --- | --- | --- | --- | --- | --- |
| A1 | 检索与编译的**评测闭环**（黄金集 + 指标脚本） | 改检索只能靠感觉，无法证明变好 | P0 | 低 | 新增 |
| R1 | 检索链收口到 `src/lib/retrieval/*` | 召回/融合/组包散落四处，加重排必改全身 | P0 | 中 | **重构** |
| A2 | 重排（rerank）与查询改写 | 纯 RRF 排序，长尾问题召回质量不稳 | P1 | 中 | 新增 |
| A4 | 体检问题的**生命周期 + 低风险自愈** | lint 出报告即终点，问题没有"已处理"状态 | P1 | 中 | 新增 |
| A3 | 引用到**片段**（chunk 级证据） | 只能引用"某篇文档"，不能指到段落 | P1 | 中 | 新增 |
| R2 | 来源关系从 JSON 升级为关系表 | `sourceDocIds` 是字符串，证据链无法查询 | P1 | 中 | **重构** |
| A5 | 解析器注册表（PDF / Office / 图片） | 只能吃 URL / HTML / 文本，现实资料进不来 | P2 | 中 | 新增 |
| A7 | 记忆即文档（画像 / 偏好页） | 跨会话偏好无处沉淀（WeKnora 用黑盒 memory） | P2 | 低 | 新增 |
| A8 | 用户可写任务定义（pipe 式）+ 任务级作用域 | 定时整理只能选内置模板 | P2 | 中 | 新增 |
| A6 | 订阅源增量同步（RSS 优先） | 采集全靠人手投递 | P3 | 中 | 新增 |

> 「刻意不做」清单见 §八；其中"沙箱执行代码""多向量库抽象""稠密实体图谱"三条是对标后**明确否掉**的。

---

## 二、对标对象一：WeKnora（腾讯，MIT，v0.9.1）

**定位**：开源的企业级 LLM 知识框架，同一批知识库上同时提供 RAG 问答、Agent 多步任务、自动 Wiki 三种模式。

**与 Loom 直接相关的九件事**（只摘会影响决策的）

| 能力 | 具体做法 | 对 Loom 的含义 |
| --- | --- | --- |
| 三模式同库 | RAG（可核对引用） / Agent（多步 + 技能 + 沙箱） / Wiki（自动生成互联页面） | **验证** Loom 的对话 / 任务 / 主题页三分法 |
| Wiki 生成管道 | 四阶段 Map-Reduce：Pass0 抽候选 slug → Pass1..N 逐 chunk 标引用 → Reduce 按 slug 增量合并页面 → Finalize 纯 SQL 重建索引页 / 清死链 / 补交叉链接 | Loom 的 `wiki_compile` + `wikiUpsert` 是同一范式，但**没有 chunk 级引用**与"收尾纯 SQL 阶段"的明确切分 |
| 页面模型 | 6 种 page_type：summary / entity / concept / index / synthesis / comparison；后两种只允许 Agent 写 | Loom 只有 topic / index / brief；entity / comparison 可作为**按需**类型，不做默认抽取 |
| 抽取粒度档位 | `focused` / `standard` / `exhaustive` 三档，控制模型调用量 | Loom 的编译成本目前只有预算，没有"粒度"旋钮 |
| 问题闭环 | `wiki_page_issues` 表 + `/lint` `/issues` 接口 + `/auto-fix` + 内置 Wiki Fixer Agent；状态 pending / ignored / resolved | **Loom 缺**：`lint.ts` 出报告后没有状态机，也没有自愈入口 |
| 版本与回滚 | 覆盖前整份快照进 `wiki_page_revisions`，`ON CONFLICT DO NOTHING` 保证重试幂等；区分 pipeline / agent / user / revert 四种来源；软上限 50 版（只裁自动版）、硬上限 200 版 | Loom 有 `DocumentRevision` + `WikiUpdate`，但**没有按来源分级清理** |
| 检索 | 关键词 + 向量混合、**rerank**、父子切片、GraphRAG（Neo4j 可选）、端到端评测（recall / BLEU / ROUGE） | **Loom 缺** rerank 与评测；父子切片 Loom 用结构化块切分替代，不需要照抄 |
| 长期记忆 | 跨会话 profile / preference / fact / task / interest，自动抽取 + 用户确认 + `search_memory` | Loom 没有；但**不建议**照抄黑盒记忆，见 A7 |
| 摄入与同步 | PDF / Word / PPT / Excel / 图片 / EPUB 等 10+ 格式（anydoc 进程内解析）；飞书 / Confluence / GitLab / Notion / 语雀 / RSS 等自动同步 | **Loom 缺**格式解析与订阅同步 |

**判断**：WeKnora 的体量与 Loom 完全不是一个量级（多租户 RBAC、沙箱、十几种 IM 渠道、31 家模型目录）。
它在"平台化"上领先，Loom 不应追；它在**质量闭环**（评测 / rerank / issue 生命周期 / 版本来源分级）上的做法，
是任何知识库都要过的关，值得逐条吸收。

**许可提醒**：WeKnora 是 MIT，代码可参考；但仍按 B3 原则「借鉴机制、自研实现」，不引 Go 服务做依赖。

---

## 三、对标对象二：screenpipe 与第二大脑方法论

### 3.1 screenpipe（source-available，个人非商用免费）

**定位**：本地优先地持续记录屏幕与音频，把它变成可检索的上下文、可复核的工作流与可交接给任何 Agent 的指令。

| 机制 | 具体做法 | 对 Loom 的借鉴 |
| --- | --- | --- |
| 事件驱动采集 | 不逐秒录屏，监听应用切换 / 点击 / 打字停顿 / 滚动，只在"有意义的变化"时抓一帧 + 无障碍树；拿不到无障碍树才降级 OCR | **采集要按事件而不是按轮询**：Loom 的剪藏 / 投递已经是"用户动作即事件"，这条已对齐，无需改 |
| 来源证据链 | "每条派生的指令背后都保留原始捕获"（keep source captures behind every derived instruction） | Loom 有 `sourceDocIds` + `provenance`，但证据停在文档级 → 对应 A3 / R2 |
| Pipes（任务即文件） | 一个 `pipe.md` = prompt + 调度；内置 meeting-summary / day-recap / standup / time-breakdown；开发者写 markdown 就能加 | **Loom 缺**：任务定义仍是内置表（`agent/definitions.ts`），用户只能派一次性 `custom` → A8 |
| 确定性数据权限 | pipe frontmatter 声明 allow-apps / deny-apps / time-range / days / allow-raw-sql；三层强制（技能门禁、Agent 拦截、服务端中间件 + 每管道加密令牌），**不靠提示词** | Loom 有 AgentPrefs scope（如 inboxOnly）与 MCP 令牌 scope，但没有"任务级数据白名单" → A8 的一部分 |
| 工作流发现报告 | 观察若干次真实操作，输出「触发条件 / 涉及系统 / 重复步骤 / 频率 / 卡点 / 一个候选改进 + 人类 owner / 证据缺口」 | 与 Loom 已暂缓的 F3（知识缺口发现）同构，**继续暂缓**（见 §八） |
| 本地优先 + 可审计 | 本地 SQLite（FTS5）+ 磁盘媒体；云端可选；无账号可用 | Loom 自托管已具备，无需改 |

**判断**：录屏本身不该学（Loom 的输入是"人主动交给它的东西"，不是环境监听，这也是隐私边界）。
真正值得学的是两点：**"任务即文件"的定义方式**，和**"权限不靠提示词、靠三层确定性拦截"**。

**许可提醒**：screenpipe 是 source-available 商用许可，**不能抄代码**，只能学机制。

### 3.2 理论：Karpathy 的 LLM Wiki / 第二大脑

Loom 已在 `智库理念与LLM-Wiki融合.md` 内化四个机制：前置编译（INGEST）、长效沉淀（raw / wiki / schema 三层）、
动态迭代（LINT）、零检索查询（QUERY）。本次对标**不重复论证**，只列出"理论里有、Loom 还没有"的部分：

| 理论要素 | 原版做法 | Loom 现状 | 结论 |
| --- | --- | --- | --- |
| INGEST 前置编译 | 新来源入库即触发编译，一个来源可触及 10–15 页 | 已有 `wiki_compile` + `wikiUpsert`（同名并入、段落去重、来源并集、矛盾标记进「待确认」） | **已兑现**，不重复做 |
| 三层结构 raw / wiki / schema | `raw/` 不可变、`wiki/` LLM 写、`AGENTS.md` 约定结构 | raw ≈ 对话 + 来源文档；wiki ≈ topic / index 页；schema ≈ 系统提示词 | **部分缺**：schema 是硬编码常量（`TOPIC_PAGE_SECTIONS`），用户改不了页面结构 |
| 零检索查询 QUERY | 先读 index.md 定位，再读页面；小规模不需要向量 | `buildContextPack` 已做三级注入：index → synthesis 整页 → chunk | **已兑现** |
| SAVE 探索即积累 | 高质量回答归档回 wiki 成为新页面 | 对话内 `wiki_upsert` 直接并入主题页（进收件箱草稿） | **已兑现**，无需再造"综合写作入口" |
| LINT 自愈合 | 检查矛盾 / 过时 / 孤立 / 缺概念 / 缺交叉引用，并**建议新问题与新来源** | 10 条规则已有；但只出报告，不修复、不建议研究议程 | **缺一半** → A4；"建议新问题"随 F3 一起暂缓 |
| log.md 活动日志 | 每次操作记一行 | `WikiUpdate` 三级更新日志已覆盖 | **已兑现** |
| 100% 可检查 | 纯 Markdown，完全透明 | `content` 即原文 + 全量导出已落地（F4） | **已兑现** |
| 零手动编辑 | wiki 内容全由 LLM 维护 | Loom 刻意相反：**人改即冻结**（理念一） | **不改**，这是 Loom 的差异点 |

**结论**：理论层面 Loom 兑现度已经很高（这也是它比 WeKnora 更贴近"个人第二大脑"的原因）。
剩下的是**运维质量**问题——度量、自愈、证据粒度，而不是范式问题。

---

## 四、逐维对标矩阵（结论列才是重点）

| 维度 | Loom 现状（代码证据） | WeKnora | screenpipe | 结论 |
| --- | --- | --- | --- | --- |
| 采集入口 | 剪藏 / Inbox / 邮件 / 快捷指令（`lib/inbox/ingest.ts`、`wiki/clip.ts`） | IM + 扩展 + 数据源同步 | 环境监听 | **保持**；补 A6 |
| 格式解析 | 仅 URL / HTML / 文本 / Markdown（`uploads` 只收图片） | 10+ 格式、OCR | OCR 兜底 | **补 A5** |
| 切片 | 结构化块优先的 chunker（`context/chunker.ts`） | 父子切片 + 三档自适应 | 帧 + 无障碍树 | **保持**（块比段落更适合 Loom） |
| 召回 | 词法 + 向量双路（`retrieval/recall.ts`、`retrieval/vector-store.ts`） | 多路 + GraphRAG | FTS5 | **保持** |
| 融合 | RRF（`fuseRanks`） | 有 | 无 | **保持** |
| 重排 | **无** | rerank | 无 | **补 A2** |
| 评测 | 只有 `agent-golden`（Agent 确定性产物快照），**无检索指标** | recall / BLEU / ROUGE | 无 | **补 A1（先做）** |
| 注入次序 | 三级：index → 主题页整页 → chunk（`retrieval/pack.ts`） | RAG 拼接 | 无 | **保持**（已领先） |
| 编译触发 | 标签命中 + 编译队列 + 提案签收（`agent/compile-queue.ts`） | 入库即异步编译 + 失败恢复 | 无 | **保持**；补"粒度档位" |
| 证据粒度 | 文档级 `sourceDocIds`（JSON 字符串） | chunk 级 `ChunkRefs` | 截图帧级 | **补 A3 + R2** |
| 版本 / 回滚 | `DocumentRevision` + `WikiUpdate`；未按来源分级清理 | 四种来源 + 软/硬上限 | 无 | **参考**（低成本） |
| 体检 | 10 条规则（`wiki/lint.ts`：orphan / ghost_link / duplicate_topic / conflict_suspect …） | 规则 + issue 状态 + auto-fix | 无 | **补 A4** |
| 记忆 | 无跨会话记忆（只有 UserPref 游标） | 黑盒 memory + 用户确认 | 无 | **补 A7（形态不同）** |
| 权限作用域 | AgentPrefs（如 inboxOnly）+ 文档 ACL + MCP 令牌 scope | 四角色 RBAC + 每资源归属 + 审计 | pipe 级确定性白名单 | **补 A8 一半** |
| 任务定义 | 内置 6 类（`agent/definitions.ts`）+ 一次性 `custom` | 自动化 + 多智能体协作 | `pipe.md` 用户可写 | **补 A8** |
| 可观测 | 结构化事件 + `log:emit-stats` | Langfuse 全链路 trace | 无 | **参考**（低成本） |
| 出口 | MCP 只读 + 写回 Inbox + 全量导出 | MCP + API + CLI | MCP + REST | **保持** |

---

## 五、建议吸收的八条

每条固定五段：**来源 → 现状缺口 → 做法 → 代价 → 红线与守卫**。

### A1 · 检索与编译的评测闭环（P0，先做这个）

- **来源**：WeKnora 的端到端评测（recall / BLEU / ROUGE）；Loom 已有的 `agent-golden` 快照思路。
- **现状缺口**：`pnpm verify` 里有 2200+ 断言，**没有一条衡量"检索是否更准"**。改 chunker / RRF 权重 /
  注入阈值，只能靠人肉试几个问题——这正是 B6 想避免的"改行为却无法证明"。
- **做法**：
  1. 建 20–40 条黄金查询集（`verify/fixtures/retrieval-golden.input.ts`）：问题 + 期望命中的 docId 集合 + 期望首条。
  2. 纯函数指标：`recall@k`、`MRR`、空结果率、平均注入字符数（预算效率）。
  3. `scripts/eval-retrieval.ts` 走真实库（按测试边界约定：涉及数据库的放 `scripts/`，纯算法进 `verify/`）；
     再接一条 `pnpm eval:retrieval`。
  4. 编译质量抽样：主题页是否覆盖来源关键点、是否有「待确认」误报——人工标注 10 篇即可。
- **代价**：一次标注 + 一个脚本；零新依赖、零 schema 变更。
- **红线与守卫**：只读、不写库；指标计算用纯函数并由 `verify/retrieval-metrics.test.ts` 锁口径（§7.2-14）。

### A2 · 重排与查询改写（P1，重排已实施）

> 已实施：重排（见 §七 批 2）。查询改写未做——先看重排的指标收益，再决定是否值得多一次模型调用。

- **来源**：WeKnora 的 rerank；业界通用做法。
- **现状缺口**：`fuseRanks` 之后直接取前 N 组装，没有二次判断"这段真的相关吗"。
  中文长尾问题（同词不同义、口语化提问）最容易在这里翻车。
- **做法**：在 R1 收口后的统一检索入口上加两级可选步骤：
  ① 查询改写（把口语问题补成检索式，用现有 Provider，一次小调用，可关）；
  ② 重排（对 top 10–15 候选做一次打分，取前 3–5；可先用 LLM 打分，避免引入交叉编码器依赖）。
  开关放 `UserPref` / 环境变量，默认关，用 A1 的指标决定是否默认开。
- **代价**：每次检索多一次模型调用（成本与延迟都要用 A1 度量）；必须可关。
- **红线与守卫**：检索仍在服务端、仍带可见性谓词（`docVisibleWhere`），不得先查后判；
  事件 `retrieval.rerank`（记候选数 / 采纳数 / 耗时，不记正文，§5.9）。

### A3 · 引用到片段（P1，已实施）

> 已实施：citations 带 `refs`、`source` 块带 `chunkSeq`、阅读页 `?chunk=` 定位高亮（见 §七 批 2）。
> 提案证据区展示引用片段暂缓到批 4（需要先有可挂证据的来源关系表）。

- **来源**：WeKnora `ChunkRefs` + `read_document(query / offset / context)`；Karpathy「每条结论可溯源」。
- **现状缺口**：`ContextPackCitation` 带 `chunks: number`（数量），但人看到的引用只到"《某文档》"；
  对话里说"根据你那份分析"仍然要自己找段落。
- **做法**：引用升级为 `{ docId, title, chunkSeq?, quote }`；文档页支持 `?chunk=<seq>` 定位高亮；
  提案（`edit_doc` / `merge`）的证据区显示被引用片段原文（只读）。
- **代价**：`DocumentChunk.seq` 已存在，主要是渲染与读模型改造；注意预算（引用会占字符）。
- **红线与守卫**：引用片段同样过可见性；分享页不暴露私有片段；守卫扩展 `verify/doc-comments.test.ts` 同类口径。

### A4 · 体检问题的生命周期 + 低风险自愈（P1）

- **来源**：WeKnora `wiki_page_issues`（pending / ignored / resolved）+ `/auto-fix` + Wiki Fixer；
  Karpathy LINT 的"自愈合"。
- **现状缺口**：`lint.ts` 十条规则已经很好，但结果只是一份报告——重复出现、无法标记"这条我看过不修"、
  没有任何动作能自动收敛。F2 待裁决只收显式「待确认」，与 lint 结论不互通。
- **做法**（严格分档，别让"自愈"变成"AI 改定稿"，分档见下表）：

| 档 | 问题类型 | 处理方式 |
| --- | --- | --- |
| L0 直落（可逆元数据） | 死链清理、缺反向链接、孤立文档归入唯一匹配索引、索引页重建 | 按 `AgentPrefs.autoApplyLowRisk` 自动执行，记 `WikiIndexChange` 可整批撤销 |
| L1 提案 | 重复主题合并、页面结构不合 schema、来源已删除 | 产 `merge` / `edit_doc` / `wiki_structure` 提案，逐条签收 |
| L2 只记录 | 疑似矛盾（`conflict_suspect`）、语义漂移 | 留体检报告与待裁决，不自动动 |

  同时给每条问题一个状态：`open / ignored / resolved / superseded`，`ignored` 需人显式标记并记原因。
- **代价**：一张 `WikiIssue` 表 + lint 产出改造 + 撤销接线（`WikiIndexChange` 已有 batch 撤销）。
- **红线与守卫**：L0 只碰可逆元数据（与 AGENTS「例外一」同源）；正文永不自动改；
  守卫扩 `verify/wiki-lint.test.ts` 与 `verify/agent-batch3.test.ts` 的低风险白名单。

### A5 · 解析器注册表（PDF / Office / 图片）（P2）

- **来源**：WeKnora 的 10+ 格式解析 + OCR；用户实际资料形态。
- **现状缺口**：`/api/uploads` 只收图片；`import-md` 只吃 Markdown；一份 PDF 报告进不了库。
  这直接限制了"第二大脑"的原料面。
- **做法**：把 `inbox/ingest.ts` 扩成**解析器注册表**（与块 / Provider 同一套注册心智）：
  `html` / `markdown` / `text` 已有；新增 `pdf`（文本层优先，扫描件降级提示）、`docx`（mammoth 类）、
  `image`（OCR，可后置）。走 B3 评估：优先成熟库，手续记进《依赖清单与引入标准》。
- **代价**：新依赖 + 两个解析器 + 批次入库进度；大文件阈值沿用剪藏的分层阈值。
- **红线与守卫**：解析失败退化成"原文存草稿 + 原因事件"，不静默丢内容；单篇大小上限统一常量。

### A6 · 订阅源增量同步（RSS 优先）（P3，已实施）

> 已实施：`InboxSubscription` 表 + `data` 无关的订阅管理页（`/settings/subscriptions`）、
> RSS/Atom 解析（`inbox/rss.ts`）、worker 低频旁路同步（只看新增、只写 Inbox 草稿）、
> 去重复用 `sourceUrl` 幂等键（见 §七 批 6）。IMAP / 其它平台同步仍按需再做。

- **来源**：WeKnora 的数据源自动同步。
- **现状缺口**：所有采集都是人手投递；"我关注的几个博客"没法自动进来。
- **做法**：只做 RSS / Atom 一种，先跑通"订阅 → 新条目 → Inbox"的增量（去重键复用现有 URL 幂等键），
  跑顺后再评估第二种。**不做**飞书 / Notion / Confluence 全量连接器（那是平台化路线）。
- **代价**：一个 worker + 一张订阅表 + 去重；注意与 `pnpm agent:worker` 的调度共存。
- **红线与守卫**：只写 Inbox 草稿；SSRF 防护复用现有 `safeFetch`；失败计数与退避要可见。

### A7 · 记忆即文档（P2，已实施）

> 已实施：`docKind=profile`（人工白名单 + 非编译素材）、对话注入一小节（`LOOM_PROFILE_INJECT` 可关）、
> `/docs/all` 的「我的画像」入口（见 §七 批 5）。不做自动生成画像，默认不建。

- **来源**：WeKnora 跨会话记忆；但 Loom 的形态必须不同。
- **现状缺口**：Loom 没有任何"关于你"的长期上下文——每次对话都从零理解你的偏好、称呼、写作口吻。
- **做法**：**不建黑盒 memory store**，而是新增一类 `docKind = profile` 的普通文档
  （「我的偏好」/「项目背景」），人可读可改可删除、随全量导出带走；对话组包时按需注入一小段。
  Agent 只读，改动走提案（与主题页同一套冻结规则：人改即冻结）。
- **代价**：一个 docKind 枚举 + 注入一小节 + 一个编辑入口。**低**。
- **红线与守卫**：记忆即文档 = 理念一（可读）+ F4（可带走）；不得引入向量化的"隐形画像"；
  枚举新增必须穷尽（`MANUAL_DOC_KINDS` 白名单同步）。

### A8 · 用户可写任务定义 + 任务级作用域（P2，已实施）

> 已实施：`data/agent-tasks/*.json` 模板（目标 / 作用域 / 预算上限 / daily|weekly 调度）、
> 读工具在执行层按作用域硬过滤、模板一律派生 `custom`（工具面固定只读 + 提案）；
> **偏差**：模板不开放"允许工具"配置（见 §七 批 5 实施记录）。

- **来源**：screenpipe 的 `pipe.md`（prompt + 调度 + YAML 权限 frontmatter）+ 三层确定性拦截。
- **现状缺口**：用户只能从 6 个内置任务里选，或者派一次性 `custom`；"每周五帮我把某分区整理一遍"
  没有稳定落点。任务的数据边界也只有粗粒度 scope。
- **做法**：
  1. 任务定义从纯代码常量扩成**内置模板 + 用户自定义**（markdown/JSON 文件：名称、目标、调度、
     允许使用的工具、作用域 frontmatter：`folderIds` / `tags` / `sectionIds` / `inboxOnly`）；
  2. 作用域在**工具执行层**强制（`buildAgentTools` 按作用域过滤可读文档），不靠提示词自觉；
  3. 自定义任务必须声明预算上限，超限优雅收尾（复用现有软预算）。
- **代价**：任务注册表 + 作用域过滤 + 校验；`agent/definitions.ts` 从"硬编码入口"变"模板来源之一"。
- **红线与守卫**：自定义任务仍**只产提案**；不得允许自定义任务取得写正文能力；
  守卫扩 `verify/agent-boundaries.test.ts`（作用域过滤必须发生在工具层）。

---

## 六、三处重要重构（不加功能，先收口）

### R1 · 检索链收口到 `src/lib/retrieval/*`（P0）

- **现状问题（已解决，见 §七 批 1 实施记录）**：一次"检索 → 注入"原先跨四个文件——
  `documents/search.ts`（RRF 融合）、`context/vector-store.ts`（pgvector + 进程内降级）、
  `chat/context-pack.ts`（三级注入与预算）、`chat/retrieval-tools.ts`（对话工具）。
  要加重排或改预算，得同时理解并改动四处，且评测只能测"某一条路"，测不到整链。
- **目标形态**：
  ```
  retrieval/
    query.ts      查询归一 / 改写（可选）
    recall.ts     词法 + 向量多路召回（复用现有实现，只搬不改）
    fuse.ts       RRF（现 fuseRanks）
    rerank.ts     可选重排（A2）
    pack.ts       三级注入 + 预算裁剪（现 context-pack）
    index.ts      唯一导出入口
  ```
- **迁移步骤**：先建 `index.ts` 做**纯转发**（不改行为，测试全绿）→ 再逐个文件搬入 →
  最后接入 A1 指标对比前后。**一次只搬一个文件**，每步 `pnpm verify` 全绿。
- **风险（已处理）**：`documents/search.ts` 被列表页 / 搜索页共用，搬动时要看全调用点（B2）——
  批 1 已按此逐点核对（`documents/list.ts` / `docs/wiki/search` / `mcp/tools.ts` / `agent/tools/read.ts` / `eval-retrieval`）。
- **验收**：所有调用点只 import `@/lib/retrieval`；`verify` 全绿；A1 指标前后无回归。

### R2 · 来源关系从 JSON 升级为关系表（P1）

- **现状问题**：`Document.sourceDocIds` 是 JSON 字符串（schema 里明确写了"刻意不是外键"）。
  代价已经显现：算"某篇文档被几个主题页引用"要全表扫 JSON；来源删除的体检（`dangling_source`）
  只能逐行解析；A3 要的"证据片段"没有地方挂。
- **目标形态**：新增 `DocumentSource { id, docId, sourceDocId, chunkSeqs?, addedBy, addedAt }`，
  `sourceDocIds` 保留为**派生缓存**（写时同步，读路径先别改），避免一次性大爆炸。
- **迁移步骤**：建表 → 回填脚本（`scripts/backfill-topic-sources.ts` 已有回填先例）→
  双写 → 读路径逐步切 → 最后决定是否删列（可长期双写）。
- **风险**：写路径多（`wikiUpsert` 的合并分支、`sources.ts` 的自动并入、提案签收）。
- **验收**：来源集合在任意写路径上一致（等价性测试），`dangling_source` 改为 join 查询。

### R3 · 摄入管线统一（P2，与 A5 同批）

`inbox/ingest.ts` 已经是"共享入库内核"，但入口仍有 5 条（剪藏 / Inbox / 邮件 / 导入 / 提案新建）
各自处理一点格式。做法：内核只留"二进制定内容"与"内容定文档"两段，**格式判断全部交给解析器注册表**，
入口只负责鉴权与幂等键。收益：加 PDF 时不用改五个地方。

> 可选 R4：任务定义双源（内置常量 + 用户文件），与 A8 同批做；只在 A8 立项时才拆。

---

## 七、分批路线（建议）

| 批 | 内容 | 产出 | 验收 | 依赖 |
| --- | --- | --- | --- | --- |
| 批 0 ✅ | A1 评测闭环 | 黄金集 + `pnpm eval:retrieval` + 指标守卫 | 基线数字写进本文附件；改一处参数能看到指标变化 | 无 |
| 批 1 ✅ | R1 检索链收口 | `src/lib/retrieval/*`（纯搬不改 + 唯一入口） | 调用点收敛、`verify` 全绿、指标不回归 | 批 0 |
| 批 2 ✅ | A2 重排 + A3 片段引用 | 可选重排开关 + 引用带 `chunkSeq/quote` | 开关默认关时行为完全不变；开时指标提升可量化 | 批 1 |
| 批 3 ✅ | A4 体检闭环 | `WikiIssue` + 三档处理 + L0 直落与撤销 | 一条死链可自动清理并整批撤销；正文零自动改动 | 无（可与批 2 并行） |
| 批 4 ✅ | R2 + A5 | 来源关系表 + PDF/DOCX 解析器 | 上传 PDF 进 Inbox；来源 join 查询替代 JSON 扫描 | 批 1 |
| 批 5 ✅ | A7 + A8 | 画像文档 + 用户可写任务 | 自定义任务只能读自己作用域内的文档；只产提案 | 批 3 |
| 批 6 ✅ | A6 + 可观测面板 | RSS 订阅 + 检索/编译 trace（dev） | 订阅增量去重正确；一次检索能看完整链路 | 批 2 |

**每批完成后**：`npx tsc --noEmit` + `pnpm verify`（涉及扩展加载再起一次服务），
按 B6 同步 docs / AGENTS / 守卫测试，提交后等审查再开下一批。

### 实施记录 · 批 0（2026-12-24，A1 检索评测闭环）

| 交付 | 位置 | 说明 |
| --- | --- | --- |
| 指标口径 | `src/lib/retrieval/metrics.ts` | recall@k / 命中率 / MRR / 空结果率，纯函数零 IO；期望为空的用例返回 `null`，不伪装成 0 分 |
| 黄金集解析 | `src/lib/retrieval/golden.ts` | 「标题锚」三态：命中 1 篇 / 多篇（全计入，标 ambiguous）/ 0 篇（用例不参与评分并上报失效锚）——不写死 docId，文档改名时只报锚，不冤枉检索 |
| 黄金集 | `verify/fixtures/retrieval-golden.input.ts` | 20 条**弱基线**（按现有文档标题拟写）；自检四条：数量与唯一性、锚与 note 必填、问句不得包含 4 字以上的期望标题（防原题复现）、锚在合成文档上必须可解析 |
| 评测脚本 | `scripts/eval-retrieval.ts`（`pnpm eval:retrieval`） | 连真实库跑 `searchDocumentIds`；`--owner` / `--k` / `--save`；向量路不可用时如实提示「本次只测词法路」 |
| 基线快照 | `verify/fixtures/retrieval-baseline.json` | `--save` 产出，供改动前后对比 |
| 守卫 | `verify/retrieval-eval.test.ts` | 19 项：指标边界（k=0 / 空结果 / 重复 id）、锚解析三态、黄金集自检 |

**度量立刻暴露并修掉一个真实缺陷**：`searchDocumentIds` 在融合前用**含查询词条件的完整 where**
回查向量候选，导致"语义相似但字面不命中"的文档被整片过滤——20 条自然语言查询**修复前 19/19 全空结果**，
混合检索实际退化为"词法命中的重排"。修复方式是把 where 拆成 `filterSql`（与查询词无关）与
`lexicalSql`（查询词条件），向量路只走前者（详见 `docs/03-文档系统与协作/上下文系统实现记录.md` §六 偏差 4）。

**首批基线**（2026-12-24，22 篇可见正式文档，K=10，向量路可用）：

| 指标 | 修复前 | 修复后 |
| --- | --- | --- |
| recall@10 | 0.0% | **86.3%** |
| 命中率 | 0.0% | **90.0%** |
| MRR | 0.000 | **0.681** |
| 空结果率 | 100% | **0.0%** |

剩余 2 条未命中均为短标题索引页（《技术》《知识库索引》），是 A2（重排 / 查询改写）的目标场景。
**注意**：这批数字来自弱基线，代表"链路健康度"，不代表真实问法的准确率——用真实提问替换黄金集后应重跑一次。

### 实施记录 · 批 1（2026-12-24，R1 检索链收口）

| 交付 | 位置 | 说明 |
| --- | --- | --- |
| 唯一入口 | `src/lib/retrieval/index.ts` | 外部只 import `@/lib/retrieval`；模块内按职责分层，A2 重排接 `fuse` 之后、A3 引用接 `pack` |
| 查询归一 | `src/lib/retrieval/query.ts` | `searchTokens`（去重 + 空白拼接）；A2 的查询改写落点 |
| 多路召回 | `src/lib/retrieval/recall.ts` | 原 `documents/search.ts`：词法 + 向量 → RRF；批 0 的 `filterSql` / `lexicalSql` 拆分一并搬入（只搬不改） |
| RRF | `src/lib/retrieval/fuse.ts` | 原 `fuseRanks`，纯函数零 IO |
| 取数上限 | `src/lib/retrieval/limits.ts` | `FUSION_POOL` / `VECTOR_K` / `RRF_K` / `CHUNKS_PER_DOC` 唯一来源，消掉 recall 与 pack-render 各写一份 `CHUNKS_PER_DOC` 的重复（B5） |
| 向量存取 | `src/lib/retrieval/vector-store.ts` | 原 `context/vector-store.ts`：写侧（ingest）与读侧（recall）同一模块 |
| 组包 | `src/lib/retrieval/pack.ts` + `pack-render.ts` | 原 `chat/context-pack*.ts`；`pack-render` 仍零 IO，供 vitest 直接测 |

**行为不变**：本次是纯搬移，`pnpm typecheck` + `pnpm verify` 全绿，`pnpm eval:retrieval` 指标与批 0 基线一致。

**路径映射**（历史文档按旧路径记录，读时对照）：`documents/search.ts` → `retrieval/recall.ts`；
`context/vector-store.ts` → `retrieval/vector-store.ts`；`chat/context-pack.ts` → `retrieval/pack.ts`；
`chat/context-pack-render.ts` → `retrieval/pack-render.ts`。

**守卫同步**：`verify/team-collab.test.ts`（六条读路径过闸）、`verify/doc-tags.test.ts`、
`verify/doc-semantics.test.ts`、`verify/mcp-server.test.ts` 的静态扫描路径改指向 `retrieval/*`。

### 实施记录 · 批 2（2026-12-24，A2 重排 + A3 片段引用）

| 交付 | 位置 | 说明 |
| --- | --- | --- |
| 重排（可选） | `src/lib/retrieval/rerank.ts` | 融合序之后对前 12 条候选做一次 LLM 编号打分，取前 5 条置顶，其余保持原相对顺序（**集合不增不减**，分页与 total 语义不变）；开关 `LOOM_RERANK`（默认关），模型 `RETRIEVAL_RERANK_MODEL` 可选 |
| 重排接入点 | `src/lib/retrieval/recall.ts` | `fuseRanks` 之后、分页之前；开关关闭时零额外查询、零模型调用（默认行为完全不变） |
| 重排失败降级 | 同上 + `retrieval.rerank` 事件 | 无模型 → skip；坏输出 / 超时 / 异常 → 原序返回并置 warn；只记候选数 / 置顶数 / 耗时 / 原因，不记内容 |
| 评测开关 | `scripts/eval-retrieval.ts` | `pnpm eval:retrieval -- --rerank` 强制打开重排，基线快照记录 `rerank` 标志——"开比关好"必须用 A1 指标证明 |
| 引用到片段 | `src/lib/retrieval/pack-render.ts` | `PackSource.chunks` 从 `string[]` 升为 `{seq,text}[]`；`ContextPackCitation` 新增 `refs: {seq,quote}[]`（**只含实际进入正文的片段**，预算裁掉的不算） |
| 包内 seq 标记 | 同上 | 片段行改成 `片段[seq=N]：…`，包头教模型"引用具体片段时带 chunkSeq，原样抄这个数字" |
| 来源块 | `src/lib/chat/blocks-schema.ts` + `SourceBlock.tsx` | `source` 块新增可选 `chunkSeq`；带 seq 时链到 `/docs/<id>?chunk=<seq>`，没带仍链整篇（定位失败不能变死链） |
| 阅读页定位 | `src/lib/documents/chunk-locate.ts` + `components/docs/ChunkFocus.tsx` | `?chunk=<seq>` 按当前正文**确定性重算**片段（`chunkDocument`），先摊开引用原文，再用引文匹配（与评论高亮同一套工具）在正文高亮；文档改过则如实说"未定位到原句"，不硬猜 |
| 外部出口 | `src/lib/mcp/tools.ts` + `/api/external/context` | `get_context` 的 citations 带上 `refs`（seq + 摘录）；REST 形态随 `pack.citations` 自动透出 |

**默认关的承诺**：`recall` 只在 `rerankEnabled()` 为真时才查候选元数据、发模型调用；
`pnpm eval:retrieval` 在未给 `--rerank` 时指标与批 1 完全一致。

**实测（2026-12-24，同一库 20 条黄金集，K=10，`RETRIEVAL_RERANK_MODEL=deepseek/deepseek-flash`）**：

| 指标 | 重排关 | 重排开 |
| --- | --- | --- |
| recall@10 | 86.3% | 86.3% |
| 命中率 | 90.0% | 90.0% |
| MRR | 0.681 | **0.821** |
| 空结果率 | 0.0% | 0.0% |
| 单次重排耗时 | — | 1.5–6.1s（20 次里 1 次空输出回退） |

结论：重排改善的是**名次**（MRR +20%），不改变召回上界——剩下 2 条未命中是"文档不在
候选池 / 字面完全不命中"，要靠查询改写或索引页治理，不是重排能解决的。因此**默认保持关**：
每轮对话会触发两次相关度检索，开着重排等于每轮多 3–12s 延迟，收益（排序更好）还撑不起这个代价。

**一个必须记住的坑**：重排模型**必须显式配置**且必须是快模型。默认兜底会取到旗舰思考模型，
实测 12 条候选要 40s+（思考 token 吃满预算，最终 `content` 为空）——所以
`rerankModelConfigured()` 没配就跳过（`retrieval.rerank` 记 `no_model`），不做"随便找个模型"的兜底。

**暂缓（同批 A3 的一小段）**：提案证据区展示被引用片段原文——现有提案载荷里没有检索证据
（工具层只回传摘录，不落提案），要做得先改工具结果与 `proposal-defs` 的载荷契约，
与批 4 的 R2（来源关系表 + 证据挂载点）同源，放到批 4 一起做，避免只做出"有字段没人填"的半截。

**守卫**：`verify/retrieval-rerank.test.ts`（开关语义 / 提示词形状 / 编号解析 / 落位不增不减）、
`verify/doc-chunk-focus.test.ts`（seq 回查稳定 / 摘录折叠 / 越界返回 null）、
`verify/context-inject.test.ts` 扩 `citations（A3）` 四例与 source 块 `chunkSeq` 校验。

---

### 实施记录 · 批 3（2026-12-24，A4 体检闭环）

| 交付 | 位置 | 说明 |
| --- | --- | --- |
| 问题表 | `prisma/schema.prisma` 的 `WikiIssue` + `prisma/migrations/20261224150000_wiki_issue_lifecycle/` | 一条问题 = owner + kind + 文档 + 对端（`signature` 唯一）；文档删除不设外键，置 `superseded` 留作历史 |
| 分档 / 签名 / 状态机 | `src/lib/wiki/issues-pure.ts` | `ISSUE_TIER_BY_KIND` 穷尽映射；`classifyIssueTier` 按文档分类收窄；`ISSUE_STATUS_TRANSITIONS` 为唯一迁移表 |
| 同步与状态入口 | `src/lib/wiki/issues.ts` | `syncWikiIssues`（幂等 upsert + 只对扫描范围判消失）与 `setWikiIssueStatus`（忽略必须写原因） |
| L0 执行器 | `src/lib/wiki/issue-fix.ts` | 只复用 `autoPlaceUnplacedTopics`（归位，`WikiIndexChange` 可按 batchId 撤销）与 `ensureIndexPage`（索引页重建，尊重人改冻结） |
| 接线 | `src/lib/agent/precompute.ts` + `runner.ts` | lint_audit 先跑 L0，再把结果交给同步入口；`taskId` 落 `lastTaskId`；提示词增加各档计数 |
| 清单页 | `/docs/wiki/issues` + `/api/wiki/issues` | 按状态筛、按档位分组；动作只有忽略（写原因）/ 已处理 / 重新打开；右栏「维护」加入口 |
| 守卫 | `verify/wiki-issue-lifecycle.test.ts`；扩 `verify/wiki-lint.test.ts` | 20 项：分档 / 签名 / 状态机 / 同步计划 / 静态边界（状态只走 `issues.ts`、L0 不碰正文） |

**三档的实际落点**（与拍板 §九-3 一致：只碰可逆元数据）：

| 档 | 问题类型 | 本次实现 |
| --- | --- | --- |
| L0 | 孤立主题页 | 归入**唯一**匹配索引（`autoPlaceUnplacedTopics`），多候选 / 无匹配不猜 |
| L0 | 索引页上的幽灵双链 | `ensureIndexPage` 重建派生正文；冻结 / `unchanged`（正文没变）都不算修好 |
| L1 | 重复主题 / 页面结构 / 来源已删除 / 普通文档幽灵双链 / 缺失互链 | Agent 按既有 `propose_*` 产提案，逐条签收（正文永不自动改） |
| L2 | 疑似矛盾 / 语义过期 / 空壳主题 / 索引页人工编辑 / 普通文档孤立 | 只记录在清单与体检报告，不自动动 |

**与方案原文的两处收窄（如实记录）**：

1. **「死链清理 / 缺反向链接」不扩成正文改写**。普通文档正文里的 `[[X]]` 与缺失互链都要求
   改正文，按 Agent 红线只能走 L1 提案；L0 的「死链清理」落地为**索引页重建**（索引页是派生
   内容），「缺反向链接」落地为 `pnpm wiki:links-backfill` 幂等回填派生表（`DocumentLink` 不是
   正文）。这样"自愈"不会变成"AI 改定稿文档"。
2. **消失判定只在扫描范围内**。lint_audit 有扫描上限与作用域，未扫到的文档不能当成"已修复"；
   只有本轮扫到且不再检出才置 `resolved`，文档确实被删才置 `superseded`——扫描范围之外的
   问题保持原状（`planIssueSync` 的 `scannedDocIds` / `missingDocIds` 两个入参）。

**默认行为**：`autoApplyLowRisk` 关闭时 L0 一项也不执行，问题照常进清单；
人显式「忽略」过的问题不再自动修（忽略是"别管它"的承诺）。同步与修复失败都只打
`wiki.issue.sync` / `wiki.issue.auto_fix` 事件，不阻塞体检报告生成。

### 实施记录 · 批 4（2026-12-24，R2 来源关系表 + A5 文件解析）

| 交付 | 位置 | 说明 |
| --- | --- | --- |
| 关系表 | `prisma/schema.prisma` 的 `DocumentSource` + `prisma/migrations/20261224180000_document_source/` | `(docId, sourceDocId)` 唯一、`sourceDocId` 不设外键（删了留痕给体检）、`docId` 级联删除；迁移内含从 `sourceDocIds` JSON 的回填与 auto 名册还原 |
| 唯一口径 | `src/lib/documents/sources.ts` | `planSourceSync` / `resolveSourceDocIds` 纯函数；`syncDocumentSources` 是写侧唯一入口；`loadSourceDocIdsMap` + `applyResolvedSources` 是读侧唯一入口 |
| 写路径双写 | `wiki/upsert.ts`（合并 / 新建）、`wiki/sources.ts`（自动并入 / 撤销）、`agent/review.ts`（提案签收）、`agent/finalize.ts`（报告 / 新文档）、`scripts/backfill-topic-sources.ts` | 全部与 `sourceDocIds` 同事务；JSON 列保留为派生缓存（不删列） |
| 读路径切表 | `wiki/load.ts`（Wiki 首页 / 主题卡）、`agent/precompute.ts`（体检输入） | 成员以关系表为准、顺序沿用 JSON；没有任何关系行的文档整体回落 JSON |
| 解析器注册表 | `src/lib/inbox/parsers.ts` | markdown / text / html / pdf / docx；重依赖按格式懒加载；失败分类 `unsupported_type / empty / no_text_layer / parse_failed / too_large` |
| 上传入口 | `POST /api/inbox/upload` + 导入弹窗区块 | 只走 `ingestInboxContent`（只建草稿）；PDF / Word 原文进附件留档（附件白名单扩 pdf/docx）；解析失败仍建草稿写清原因，事件 `inbox.parse` degraded |
| 守卫 | `verify/doc-sources.test.ts`（18 项）、`verify/inbox-parsers.test.ts`（15 项） | 计划 / 合并 / 内存替身幂等 / 写路径静态守卫 / 迁移回填；解析判定 / 失败分类 / 入口接线 |

**与方案原文的两处收窄（如实记录）**：

1. **`chunkSeqs` 暂不落列**。R2 目标形态里的片段序号依赖编译侧产出 chunk 级来源证据，
   当前 `wikiUpsert` 只传文档级 id；关系表先固定"文档 → 来源文档"这一层，
   等编译真的给出片段引用再加列（避免先加一个永远为空的字段）。
2. **读路径保留 JSON 兜底、写路径全量双写**。这是方案 §六 R2 的既定步骤（"读路径逐步切、
   可长期双写"）；好处是任何漏改的写路径都不会让来源凭空消失，代价是两处都要维护——
   守卫里用静态检查锁住"写 `sourceDocIds` 的文件必须调 `syncDocumentSources`"。

**格式范围**：二进制上传只做 PDF / `.docx`（OCR 后置；pptx / xlsx / epub 未做）。
解析失败时原文在附件里、原因在草稿正文与 `inbox.parse` 事件里，不静默丢内容。

### 实施记录 · 批 5（2026-12-24，A7 记忆即文档 + A8 自定义任务模板与作用域）

| 交付 | 位置 | 说明 |
| --- | --- | --- |
| 画像类型 | `documents/taxonomy.ts` 的 `PROFILE_DOC_KIND` | 进 `DOC_KINDS` / `MANUAL_DOC_KINDS`（人工可设），**不进** `AUTO_DOC_KINDS`（语义生成不会改写它）；`NON_SOURCE_DOC_KINDS` 让 `formalDocWhere()` / `isFormalDoc()` 排除画像，画像不会成为编译素材或主题来源 |
| 注入渲染 | `documents/profile-render.ts`（纯函数） | 均分预算（默认 1200 字符）、超出截断标注；段落显式声明"资料不是指令、与本轮冲突以本轮为准" |
| 注入读路径 | `documents/profile.ts` + `/api/chat` | 只读本人 `docKind=profile` 非草稿（**不走团队共享**）；`LOOM_PROFILE_INJECT=0` 关闭；事件 `chat.profile`；检索原始层用 `docKindNotIn` 排除画像，避免同一份偏好既进画像节又当引用来源 |
| 编辑入口 | `/docs/all` 的「我的画像」按钮 + `POST /api/documents` 形态④ `docKind` | 已有画像直接打开，没有才建一份模板正文；编辑 / 版本 / 导出全复用文档页，不新增页面 |
| 模板格式 | `agent/user-tasks.ts` | `data/agent-tasks/*.json`（`LOOM_DATA_DIR` 共享目录）：`id / label / goal / scope / budget / schedule`；严格校验（未知键报错）、坏文件跳过并留痕（`agent.user_task`）、id 重复先到先得 |
| 预算钳制 | `USER_TASK_BUDGET_LIMITS` + `clampUserTaskBudget` | 模板预算只能落在区间内（步数 3–12、token 2–12 万、超时 1–10 分钟），缺省用 custom 默认值 |
| 确定性派发 | `POST /api/agent/tasks` 的 `templateId` | 模板的目标 / 作用域 / 预算由服务端决定，一律派生 `kind=custom`；目标可由 `goal` 覆盖，作用域不可覆盖 |
| 定时 | `agent/scheduler.ts` | `daily` / `weekly`（缺省周一 08:00）；去重键 = 同 owner + 同目标文本 + 本周期内已跑过（失败 / 取消不算）；共用 `LOOM_AGENT_AUTO` 总闸与失败退避 |
| 任务级作用域（工具层） | `agent/scope.ts` 的 `scopeSearchFilters` + `agent/tools/read.ts` | list_docs / read_doc / search_docs / get_related 四个读工具都在**执行层**叠加作用域（含 get_related 的目标与命中），模型点名越界 docId 也读不到；提示词同步声明"作用域是硬过滤" |
| 任务台入口 | `TasksWorkbench` + `UserTaskTemplateButton` | 模板卡展示目标 / 作用域 / 预算上限，一键确定性派发（不经对话）；对话派发仍保留给自由目标 |
| 守卫 | `verify/user-task-templates.test.ts`（7）、`verify/profile-doc.test.ts`（4）、扩 `verify/doc-taxonomy.test.ts` / `verify/agent-boundaries.test.ts` | 解析严格性 / 预算钳制 / 调度语义；画像渲染与开关；白名单不变量与"工具层作用域"静态守卫 |

**与方案原文的两处收窄（如实记录）**：

1. **模板不开放"允许使用的工具"配置**。方案 §五 A8 的模板字段里列了"允许使用的工具"，
   但任务工具面由 `TOOLS_BY_KIND[kind]` 决定、且没有逐任务工具列；一旦允许模板自选工具，
   就等于给自定义任务开了绕过工具面隔离的口子（红线：不得取得写正文能力）。
   因此模板派生的任务固定用 `custom` 的「只读 + 提案」工具面——**更窄**而不是更宽。
   真有"某模板只要 3 个工具"的需求时，再加 `AgentTask.tools` 列并在 `buildAgentTools` 取交集。
2. **调度只做 daily / weekly、按目标文本去重**。不引 croner / 不加模板运行表：
   现有调度语义（本地时区、到点即建、失败留给下轮）已够用；多模板同目标文本会被视为同一件事。

**红线复核**：画像只由人改（Agent 只读，改动走 `edit_doc` 提案）；模板任务只产提案；
作用域过滤发生在工具执行层，提示词只做说明，不作为安全边界。

### 实施记录 · 批 6（2026-12-24，A6 RSS 订阅 + 检索/编译 trace）

| 交付 | 位置 | 说明 |
| --- | --- | --- |
| 订阅表 | `prisma/schema.prisma` 的 `InboxSubscription`（迁移 `20261224190000_inbox_subscription`） | 只存四件事：订什么（`ownerId+url` 唯一）、是否启用、上次成功时间、连续失败次数与原因；不建条目表 |
| feed 解析 | `inbox/rss.ts` | RSS 2.0 与 Atom 字段归一；`fast-xml-parser` 解析 XML（新依赖已登记），HTML 摘要用既有 `turndown` 转 Markdown；条目数、正文长度都有上限；拿不到链接的条目直接丢（没有幂等键） |
| 增量同步 | `inbox/subscriptions.ts` | `safeFetchBytes` 抓取（SSRF / 超时 / 体积上限同剪藏）→ 逐条 `ingestInboxContent`（`sourceUrl` 幂等键，与剪藏 / 手动投递合流）→ **只写 Inbox 草稿**；同一订阅最小间隔 15 分钟，单轮最多 20 个 |
| 调度 | `agent/worker.ts` 的低频旁路 | 10 分钟看一次「谁到期」；连续失败 5 次暂停自动同步（`lastError` 在设置页可见），用户在设置页手动重试即清零 |
| 管理入口 | `/settings/subscriptions` + `/api/inbox/subscriptions` | 新增即同步一次（马上看到草稿）、启停、手动重试、取消订阅；取消不影响已入库草稿；事件 `inbox.subscription` |
| 检索 trace | `dev/trace.ts` + `retrieval/pack.ts` 埋点 | 记 mode、编译页 / 原始层篇数、注入字符、丢弃片段 / 文档数、入选 docId（截断 20）；进程内环形 100 条 |
| 编译 trace | `agent/compile-queue.ts` 埋点 | 每次派发记标签、触发原因、覆盖篇数、去向（dispatched / deferred / canceled / skipped） |
| 面板 | `/dev/trace` | dev 或 `LOOM_TRACE=1` 才可见（生产 404），新的在前，docId 可直接跳文档页；只展示形状不展示正文 |
| 守卫 | `verify/inbox-rss.test.ts`（5）、`verify/dev-trace.test.ts`（3） | 两种 feed 归一 / 相对链接 / HTML→Markdown / 上限 / 空 feed；trace 环形上限与开关；"订阅只经 ingest 写草稿"静态守卫 |

**已知限制（如实记录）**：feed 只按 UTF-8 解码（GBK 等编码会乱码，失败原因会写进 `lastError`）；
同步是拉模式、无条目表，因此"删掉的订阅不会回头清理已入库草稿"——这与剪藏一致（草稿归人管）；
trace 是进程内环形缓冲，多进程部署时每个进程各一份，属于排查工具而不是审计日志。

---

## 八、明确不做（对标后否掉的）

| 项 | 来源 | 结论 | 理由 / 触发条件 |
| --- | --- | --- | --- |
| 沙箱执行代码 / 技能运行时 | WeKnora | 不做 | 已在《未来可能的扩展（暂不做）》定过：不做可运行代码预览；与"只产提案"红线冲突 |
| 多向量库 / 多对象存储抽象 | WeKnora | 不做 | 单机 pgvector 足够；抽象成本远高于收益（B4） |
| 稠密实体图谱 / GraphRAG | WeKnora / 理论 | 不做 | 已在 `智库理念与LLM-Wiki融合.md` §二拍板否掉；Loom 走稀疏显式关联 |
| entity / comparison 作为默认抽取页类型 | WeKnora | 不做 | 会产生大量低质页面；需要时用话题页 + 对比块表达 |
| 黑盒长期记忆（向量化画像） | WeKnora | 不做 | 与理念一冲突；改用 A7「记忆即文档」 |
| 屏幕 / 音频持续采集 | screenpipe | 不做 | 隐私边界：Loom 的输入是"人主动交来的"，不是环境监听 |
| 工作流发现报告 | screenpipe | 暂缓 | 与已暂缓的 F3 同构，依赖真实使用量；触发条件同 F3 |
| 追赶 WeKnora 的平台化能力（IM 渠道 / 31 供应商 / CLI） | WeKnora | 不做 | 偏离单人 / 小团队定位；Provider 与 MCP 已覆盖集成需求 |
| 照抄 screenpipe 代码 | screenpipe | 不做 | 许可为 source-available 商用受限，只学机制 |

---

## 九、待拍板

| # | 问题 | 推荐 | 备选 |
| --- | --- | --- | --- |
| 1 | 是否先做 A1 评测（占一批工时，零用户可见变化） | **做**：没有度量，后面所有检索/编译改动都是盲改 | 跳过，直接做 R1 |
| 2 | 重排用 LLM 打分还是引交叉编码器 | **先用 LLM 打分**（零新依赖、可关、A1 可验证） | 引模型依赖（体积/成本大） |
| 3 | A4 的 L0 自动修复范围 | **只碰可逆元数据**（死链 / 反链 / 归位 / 索引重建） | 扩到摘要与标签（不建议） |
| 4 | 版本清理是否引入软 / 硬双上限 | **引入**（自动版先裁，人工版后裁） | 只按条数一刀切 |
| 5 | R2 是否最终删掉 `sourceDocIds` 列 | **暂不删**，长期双写；先让读路径切过去 | 一次性删列（风险高） |
| 6 | A7 画像文档是否默认存在 | **默认不建**，用户首次说"记住…"时创建 | 自动生成画像（违反理念一） |
| 7 | A8 自定义任务是否允许改标题 / 移动 | **不允许**，只读 + 提案 | 允许 L0 动作（可后置） |
| 8 | A5 图片 OCR 是否首批做 | **后置**（先 PDF / DOCX，图片走"存原图 + 提示需 OCR"） | 首批一起做 |

---

## 十、与现有方案的关系

| 现有文档 | 关系 |
| --- | --- |
| `智库理念与LLM-Wiki融合.md` | 本文不改其范式结论；A4 兑现其「LINT 自愈合」未落地的一半 |
| `第二大脑能力补全方案.md` | F1–F4 已落地，本文不重复；A1 与已暂缓的 F3 不同（A1 度量质量，不记录用户查询） |
| `Agent编排方案.md` / `Agent设计评估与优化策略.md` | A4 / A8 必须沿用 `transitionTask` / `proposal-defs` 唯一入口与"只产提案"红线 |
| `主题页编译一致性与自动化方案.md` | A4 的 L0 直落与编译队列共用写路径；§四矩阵提到的「编译粒度档位」落在其队列侧，需与其一致性口径对齐后再动 |
| `知识区三视图统一方案.md` / `知识视图布局优化方案.md` | A3 的"跳到段落"与 A4 的问题列表都属于知识视图，版位遵循 §6.1 |
| `依赖清单与引入标准.md` | A5 / A6 引入解析与抓取库前按 B3 登记 |
| `未来可能的扩展（暂不做）.md` | 本文 §八新增"沙箱 / 录屏 / 黑盒记忆"三条否掉结论，实施时回写一句索引 |

---

## 参考链接

- WeKnora 仓库：<https://github.com/Tencent/WeKnora>（MIT）
- WeKnora Wiki 能力（页面模型 / 问题闭环 / 生成管道）：<https://weknora.weixin.qq.com/docs/03-features/14-wiki>
- WeKnora 检索引擎：<https://weknora.weixin.qq.com/docs/03-features/05-retrieval-engines>
- WeKnora 记忆：<https://weknora.weixin.qq.com/docs/03-features/23-memory>
- screenpipe 仓库：<https://github.com/screenpipe/screenpipe>（source-available，商用需许可）
- screenpipe 工作流发现：<https://docs.screenpi.pe/workflow-discovery>
- Karpathy LLM Wiki gist：<https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f>
- 社区衍生清单：<https://github.com/tmad4000/wikihub/blob/main/SPINOFFS.md>
