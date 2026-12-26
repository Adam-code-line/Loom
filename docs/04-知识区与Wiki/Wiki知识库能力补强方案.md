# Wiki 知识库能力补强方案（INGEST / QUERY / LINT 与 Schema）

> 记录日期：2026-12-09
> 状态：**已实施（2026-12-09）**
> 定位：对现有智库（LLM Wiki）能力做一次诚实盘点，指出与目标形态的差距，
> 给出分批可落地的补强方案。原则不变：**Wiki 页就是 Document**，不新建存储与检索设施，
> 不引入新依赖，所有 AI 产出先进草稿/提案、由人确认。
>
> 上位文档：
> - `docs/00-总览与理念/智库理念与LLM-Wiki融合.md`（三理念、RAG 与 Wiki 互补、八条已拍板决策）
> - `docs/04-知识区与Wiki/智库实施方案.md`（能力层 P0–P3 已实施）
> - `docs/04-知识区与Wiki/智库可感知方案.md`（感知层四阶段已实施）
> - `docs/05-对话与Agent/Agent编排方案.md`（任务 / 提案 / 签收三层）
> - `docs/04-知识区与Wiki/主题视图与分层知识图谱方案.md`（主题首页与分层图谱）
>
> 关联代码：`src/lib/wiki/*`、`src/lib/retrieval/pack*.ts`、
> `src/lib/agent/{lint,precompute,clusters,definitions,scheduler,signals}.ts`、
> `src/app/api/documents/[id]/route.ts`、`prisma/schema.prisma`。

---

## 一、结论先行

三套机制**都已经跑通**，且工程约束（草稿人审、可见性谓词、提案制、事件留痕）比原版更严谨。
但对照「摄入时提前编译、查询时直接复用、定期自检维护」这个目标，当前差距集中在五处：

1. **没有矛盾检测**：LINT 六条规则里没有任何跨页语义对比，「发现矛盾时标记」目前不存在；
2. **索引页是死能力**：`docKind="index"` 只有标签与筛选项，没有任何代码负责生成/维护，
   原版「每次摄入更新 index.md」这一环缺失；
3. **摄入归并不可靠**：标题精确字符串匹配 + 无唯一约束 + 读改写无事务，
   近似标题会建重复页，并发整理可能丢内容；
4. **编译页的查询价值被削弱**：QUERY 只注入主题页的摘要 + 2 个片段（每段截 220 字），
   「整页已综合」的优势没有兑现；
5. **维护闭环是断的**：定时体检默认关闭，没有「反复检索到同一主题 → 建议编译」的回路，
   LINT 缺「缺失交叉引用」这类最有价值的建议。

本方案按 **P0 正确性 → P1 索引页与页面 Schema → P2 查询质量 → P3 维护闭环** 四批推进，
每批独立可交付、可回滚。

---

## 二、现状盘点（以代码为准）

### 2.1 INGEST 摄入

| 路径 | 触发 | 产物 | 代码 |
| --- | --- | --- | --- |
| 对话轻整理 | 模型按提示词时机调 `wiki_upsert`；或注入后点「整理为主题页」；或模板卡预设指令 | `inbox=true` 的 synthesis 草稿；命中同名页则段落级去重后追加 | `src/lib/wiki/wiki-tool.ts`、`src/lib/wiki/upsert.ts` |
| 后台批量编译 | `wiki_compile` 任务（任务台 / 待编译卡 / 建议） | `propose_new_doc` / `propose_edit` 提案，人签收后落库 | `src/lib/agent/precompute.ts`、`src/lib/agent/definitions.ts` |

关键细节：

- 查重条件：`ownerId + docKind="synthesis" + title 完全相等`；
- 去重算法：段落切分 + bigram 词集 overlap 系数 ≥ `0.7`（`WIKI_DUP_THRESHOLD`）；
- 溯源：`sourceConversationId`、`sourceMessageIds`、`sourceDocIds`（JSON 数组、非外键）；
- 双链：每次实质写入都重算 `DocumentLink` 派生表；
- 事件：`wiki.ingest`（created / merged / noop）。

### 2.2 QUERY 查询

`src/lib/retrieval/pack.ts` 是两级：

1. 编译知识层：`docKind ∈ {index, synthesis}` 混合检索取 top 2，置顶并标「编译知识」；
2. 原始层：普通检索取 top 3，排除已被①选中的文档；
3. 渲染：骨架行（标题/类型/标签/摘要）+ 每篇最多 2 个片段，单段硬截 220 字
   （`retrieval/pack-render.ts`）；`source` 块带 `level: "wiki" | "raw"`。

### 2.3 LINT 与 SAVE

- 六条体检规则：`orphan` / `semantic` / `dangling_source` / `ghost_link` /
  `empty_topic` / `duplicate_topic`（`src/lib/wiki/lint.ts`）；
- 运行方式：`pnpm wiki:lint`（只读脚本）、`lint_audit` Agent 任务
  （预计算给报告骨架 + 模型补总评与修复提案）、每周一定时（`scheduler.ts`，
  但受 `LOOM_AGENT_AUTO=1` 控制，**默认关**）；
- 修复一律走提案：`propose_tags` / `propose_move` / `propose_edit` / `propose_links`
  （`propose_links` 已支持把 `[[双链]]` 合并进文末 `## 相关主题`，见
  `mergeRelatedSection`）；
- SAVE：`wiki_upsert` 命中已有页即「并入而非另存」，段落级去重兜底。

### 2.4 Schema 现状

分三层，**不是**原版的 frontmatter + AGENTS.md 模式：

1. **DB Schema（权威）**：`Document` 的 `docKind` 是 String 列，合法值收敛在
   `src/lib/context/semantics.ts` 的 `DOC_KINDS`；`index/synthesis/brief`
   被排除在 `AUTO_DOC_KINDS` 之外，AI 自动语义永远不会产出这三类；
2. **页面 Schema（约定）**：只存在于提示词与 guide——结论先行、不确定标「待确认」、
   `wiki_compile` 还要求每条结论标 `[docId]`、结尾 `## 相关主题` 用双链；
   **没有可执行的校验**；
3. **派生 Schema（只读视图）**：`TopicCard / TopicIndex`（`src/lib/wiki/topics.ts`）
   定义主题卡、分类、状态机（`broken > empty > partial > stale > ok`）、
   相关主题与待编译；Wiki 首页与图谱共用 `loadTopicIndex` 一个取数口径。

---

## 三、不足清单

| 编号 | 问题 | 证据 | 影响 | 严重度 |
| --- | --- | --- | --- | --- |
| G1 | 无矛盾检测与标记 | `lint.ts` 六条规则均不比较结论内容 | 错误/冲突结论会长期共存并被引用，错误复利 | 高 |
| G2 | 索引页无生成/维护 | 全库搜索仅读取 `docKind="index"`，无写入点 | 「目录导航 + 零检索查询」缺一环，页数增长后靠检索碰运气 | 高 |
| G3 | 摄入标题精确匹配 | `upsert.ts` 的 `title: page` 精确查询 | 近似标题建重复页；改名后再整理会另起一篇 | 高 |
| G4 | 无唯一约束、无事务 | `schema.prisma` 只有 `@@unique([ownerId, externalId])`；upsert 为读-改-写 | 并发整理丢更新或产生重复页 | 高 |
| G5 | 去重仅词法 | `tokenOverlap` 只判复述；相反结论会被当新段落 | 语义重复与矛盾都漏过 | 中高 |
| G6 | 编译页只注入片段 | `retrieval/pack-render.ts` 每篇 2 段 × 220 字 | 主题页的「跨文档综合」优势被 chunk 化抵消 | 中高 |
| G7 | LINT 缺「缺失交叉引用」 | 只有 `ghost_link`（死链），不推荐应链未链 | 关联靠人手动维护，图谱稀疏 | 中 |
| G8 | 定时体检默认关 | `LOOM_AGENT_AUTO=1` 才启用 | 「定期维护」在默认部署下不发生 | 中 |
| G9 | 无命中驱动的编译建议 | 编译建议只看标签簇（2026-12-25 起覆盖判定改为来源口径 `planClusterAction`，仍不看检索热度） | 高频问题仍走原 RAG，不会沉淀成主题页 | 中 |
| G10 | 页面结构不可校验 | 只靠提示词约束 | 模型漏「来源/待确认」时无人发现 | 中 |
| G11 | 无 wiki 变更日志 | 有 `DocumentRevision`，但无知识层变更视图 | 「这次整理改了什么」只能逐篇翻历史 | 低 |
| G12 | 来源只到 docId | `sourceDocIds` 无段落/引用句锚点 | 结论溯源粒度粗，人工复核成本高 | 低 |

---

## 四、参考项目与最佳实践

### 4.1 直接对标：LLM Wiki 系

| 来源 | 借鉴点 | 对 Loom 的用法 |
| --- | --- | --- |
| Karpathy LLM Wiki gist | INGEST 同时更新 `index.md`、记录 `log.md`；LINT 建议新问题与新来源 | 补索引页生成与 wiki 变更日志；命中驱动的编译建议 |
| [Pratiyush/llm-wiki](https://github.com/Pratiyush/llm-wiki) | 7 工具面：query/search/list_sources/read_page/lint/sync/export | 补齐 MCP 侧「索引/体检/导出」缺口时的能力清单 |
| [Foam](https://github.com/foambubble/foam) | Orphans / Placeholders / Related Notes 三视图 | 孤儿与幽灵双链已有；「Related」对应缺失交叉引用建议 |
| [DeepWiki-Open](https://github.com/AsyncFuncAI/deepwiki-open) | 从语料批量生成互联 wiki 站 | 索引页与主题页批量重建的交互参照 |

### 4.2 机制借鉴：记忆与知识系统（只借鉴，不引依赖）

| 来源 | 借鉴点 | 落在本方案哪 |
| --- | --- | --- |
| Mem0 | 写入路径做冲突处理：ADD / UPDATE / DELETE，而不是无脑追加 | P0-1 归并策略、P0-2 矛盾候选 |
| Zep / Graphiti | 事实带 `valid_at / invalid_at` 与出处，双时态 | P0-2 的「结论时效/冲突」字段化思路（不建图库） |
| Letta / MemGPT | sleep-time compute：闲时后台整理 | P3 体检/编译错峰执行 |
| A-MEM | Zettelkasten：卡片=页、链接=组织 | 主题页原子化与「标题即主题」约定 |
| Swarm Knowledge Base | 多智能体对草稿打分再落库 | P0-2 冲突结论先标记、后人工确认 |
| qmd | 本地 BM25 + 向量混合检索 | 已有自研混合检索，不引 |

### 4.3 检索与写作理论

- **Small-to-Big（Parent Document Retrieval）**：用小块命中、回取整页/父块。
  LlamaIndex `ParentDocumentRetriever` 与 Anthropic《Contextual Retrieval》都主张
  「命中后给足上下文」，这正是 P2-1 的理论依据；
- **RAPTOR / 层次摘要**：自下而上聚成多层摘要树，适合「先目录后页面」的导航，
  对应 P1 索引页与 P2-2 的规模阈值策略；
- **Evergreen Notes（Andy Matuschak）**：一页一个概念、标题即主张、密集互链。
  对应 P1-2 的页面结构约定与 P0-3 的缺失链接建议。

### 4.4 结论

**零新依赖、零新存储**。上述项目只用于校准机制；实现仍走
「纯函数放 `src/lib/wiki/*` + verify 直测」的既有路径。

---

## 五、改进方案

### P0：正确性止血（先做，独立可交付）

#### P0-1 摄入标题归并与唯一性

**目标**：近似标题不再静默新建；并发整理不丢内容。

**设计**：

1. 把标题归一/相似度从 `lint.ts` 抽到新文件 `src/lib/wiki/title.ts`
   （`normalizeTitle` / `titleSimilarity`），`lint.ts` 改为 re-export，避免纯函数反向依赖；
2. `wikiUpsert` 查重改为三步：
   - 精确同名 → 现状合并；
   - 近似标题（Dice ≥ 0.75）→ **不自动建页**，返回
     `meta.outcome="needs_choice"` 与候选列表（id/title/来源数/更新时间），
     由模型转问用户，或用户确认后再带 `mergeInto` 参数重试；
   - 都不命中 → 新建草稿。
3. 并发保护：`prisma.$transaction` 内先
   `SELECT pg_advisory_xact_lock(hashtext(ownerId || ':' || page))`，再查再写；
4. DB 不变式：手写部分唯一索引
   `CREATE UNIQUE INDEX ... ON "Document"("ownerId","title") WHERE "docKind"='synthesis'`，
   放 `prisma/sql/wiki-synthesis-unique.sql`，按 `doc-kind-index.sql` 先例幂等执行
   （Prisma schema 不支持 partial unique，需在 schema 注释中说明）；
5. `PATCH /api/documents/[id]` 改标题时：若目标是 synthesis 且与他人同名，
   返回 409 + 候选页，提示「并入」而不是直接报错。

**改动文件**：`src/lib/wiki/title.ts`（新）、`src/lib/wiki/upsert.ts`、
`src/lib/wiki/lint.ts`、`src/lib/wiki/wiki-tool.ts`（参数与话术）、
`src/app/api/documents/[id]/route.ts`、`prisma/sql/wiki-synthesis-unique.sql`（新）。

**验收**：`verify/wiki-upsert.test.ts` 增「近似标题返回候选不建页」「并发两次只产生一页」
「标题冲突 409」；索引脚本重复执行幂等。

#### P0-2 矛盾候选与标记

**目标**：整理时能发现「同一主题、相反结论」，并以人可见的方式标记，而不是照单追加。

**设计**（纯函数 `src/lib/wiki/conflict.ts`，零依赖）：

1. 候选单元：段落（沿用 `splitParagraphs`）；
2. 三条确定性信号：
   - **数值冲突**：同一主体 + 同一指标，数值/日期/单位不同（规范化后比较）；
   - **极性冲突**：高词法重叠（overlap ≥ 0.6）且否定词极性相反
     （不/无/未/禁止/避免 vs 应/必须/支持），或明显反义对；
   - **结论对撞**：同页两个 `## 结论` 小节各自的首段，语义向量相似但极性相反；
3. 处置策略（推荐，防幻觉优先）：
   - **不覆盖旧结论、不丢弃新结论**；新段落照常写入，但在段末追加一行
     `> ⚠ 与《另一页/另一节》的说法不一致，待确认（来源：docId）`；
   - `wikiUpsert` 的 `meta` 增加 `conflicts: ConflictPair[]`，整理完成卡展示「发现 N 处疑似矛盾」；
   - 同一次整理内不重复标记。
4. 不做自动裁决——裁决永远是人或后续 `lint_audit` 提案。

**验收**：新增 `verify/wiki-conflict.test.ts`：数值冲突、极性冲突、同义复述不误报、
无冲突不产生标记、标记行不破坏块解析。

#### P0-3 LINT 补两条规则

1. **`missing_link`（缺失交叉引用）**：
   - 候选对：共享主题标签，或 `docEmbedding` 余弦 ≥ 0.82；
   - 排除：任一方向已有 `DocumentLink`、正文已出现 `[[对方标题]]`、草稿；
   - 报告文案给出「建议互链」与理由；修复复用**已有** `propose_links`
     （`link_suggestions` 会写进 `## 相关主题`），无需新提案类型。
2. **`conflict_suspect`（疑似矛盾）**：同标签/同主题页范围内跑 P0-2 的信号，
   产出「文档 A 的说法与文档 B 不一致」的报告项；
   - `lint_audit` 的 guide 增一条修复路径：`propose_edit` 给其中一处加「待确认」标注，
     或 `propose_links` 互链便于人工对照；
   - 不自动改写任何结论。

**改动文件**：`src/lib/wiki/lint.ts`、`scripts/wiki-lint.ts`（脚本输出分组）、
`src/lib/agent/precompute.ts`（报告骨架分组）、`src/lib/agent/definitions.ts`（guide）、
`verify/wiki-lint.test.ts`。

#### P0-4 事件口径

`wiki.ingest` 增加 `reason`（`created | merged | noop | near_title | conflict`）；
`wiki.lint` summary 增加 `missing_link` / `conflict_suspect` 计数。
只扩字段，不改事件名，兼容既有日志消费者。

---

### P1：索引页与页面 Schema v2

#### P1-1 索引页自动生成（把 `index` 从标签变成能力）

**目标**：每次主题页增删改后，自动维护一篇可人读、可检索的「知识库索引」。

**设计**：

1. 纯函数 `src/lib/wiki/index-page.ts`：
   `buildIndexPage(topicIndex): { title, content, hash }`；
   - 按分类分组，每条：`- [[主题页标题]] — 导语（N 篇来源 · 更新于 X）`；
   - 不链 id、不写相对路径，保持用户语言；
   - 内容稳定排序（分类 key → 标题），保证同输入同输出（可哈希）；
2. 落点：固定标题（默认「知识库索引」，可 env 覆盖）、`docKind="index"`、
   `inbox=false`；
3. 写入策略分两步，避免一次动太多写入点：
   - **P1 第一步（手动/定时）**：新增 `/api/wiki/index/rebuild` 与
     `npx tsx scripts/wiki-index-rebuild.ts`，仅供 Wiki 首页按钮与运维使用；
   - **P1 第二步（写入点）**：在「主题页新建 / 转正 / 并入 / 删除」四个点调用
     `ensureIndexPage(ownerId)`，沿用「派生数据在写入点一起算」的既有规矩。
4. **人改即冻结**：新增 `Document.derivedHash String @default("")`；
   重建前若 `contentHash(current) !== derivedHash`，说明人改过，**停止覆盖**，
   由 LINT 报 `index_manual`（提示「索引页已被人工编辑，自动维护已暂停」）；
5. 幂等：生成结果哈希与上次相同则不写库、不产生版本。
6. QUERY：索引页天然属于编译知识层，无需新协议；若 top1 命中索引页，
   仅在包的头部追加「目录命中」一行与主题链接标题（不占大预算）。

**改动文件**：`src/lib/wiki/index-page.ts`（新）、`src/lib/wiki/ensure-index.ts`（新）、
`src/app/api/wiki/index/rebuild/route.ts`（新）、`prisma/schema.prisma` + 迁移、
`src/lib/agent/review.ts`（签收主题页后触发）、`src/lib/wiki/upsert.ts`。

**验收**：新增 `verify/wiki-index.test.ts`：空库不建页；3 主题 2 分类输出正确；
人工编辑后不覆盖且产 `index_manual`；重复重建幂等；删除主题页后索引同步移除条目。

#### P1-2 页面 Schema v2（约定 + 可校验）

**目标**：让「主题页该长什么样」从口头约定变成可检查的规则，但不引入 frontmatter。

**约定**（同步进系统提示词、`wiki_compile` guide、演示种子）：

```text
# 标题（主题名，名词短语，不带日期）
> 导语（≤ 120 字，结论先行）

## 结论
## 依据（每条结论后标来源：[docId]）
## 待确认
## 相关主题（[[双链]]）
```

**校验**：纯函数 `validateTopicPage(content)` 返回缺失节、无来源引用、导语过长等；
由 LINT 输出 `page_schema` 类问题，**不改正文、不阻断保存**；
`wiki_upsert` 的返回话术提示模型补齐。

**验收**：新增 `verify/wiki-schema.test.ts`；演示种子页全部通过校验。

---

### P2：QUERY 质量（让编译页真正值回票价）

#### P2-1 top1 编译页整页注入（small-to-big）

**设计**：

1. `PackSource` 增加 `full?: string`；`context-pack.ts` 对 top1 编译页
   额外取 `content`；
2. `renderContextPack` 先放整页，再放其余来源的片段；整页占用预算上限
   默认 `60%`（`WIKI_FULL_PAGE_RATIO` 可调）；
3. 段落感知裁剪：超预算时优先保留「## 结论」整节与各节首段，
   而不是硬截 220 字；
4. 原始层行为完全不变——这是回归红线（未命中主题页时输出必须与现在一致）。

**改动文件**：`src/lib/retrieval/pack.ts`、`src/lib/retrieval/pack-render.ts`、
`verify/context-inject.test.ts`。

**验收**：命中主题页时整页进入且未超预算；未命中时逐字节回归一致；
`source` 块 `level=wiki` 与 citations 计数正确。

#### P2-2 规模阈值与导航

- `WIKI_MAX_DOCS` 改为 env（默认仍 2）；
- 当正式主题页数 > 120（env 可调）时，检索顺序改为「索引页 → 主题页」：
  先取索引页面的分类/标题行作为目录，再取 2 个主题页；
- 不引入新表、新模型调用，纯粹调整组包顺序。

---

### P3：维护闭环

#### P3-1 定时体检可见化

- 设置页增加「每周自动体检」开关，写入 `UserPref`（`scope="agent"`，
  `{ autoLintWeekly: boolean }`），不改表结构；
- 调度器在环境开关 `LOOM_AGENT_AUTO=1` 的前提下，再读用户偏好；
- 关闭时 Wiki 首页仍显示「距上次体检 N 天」与一键体检入口（`signals.ts` 已有数据）。

#### P3-2 命中驱动的编译建议

**目标**：RAG 反复命中同一批文档 → 建议编译成主题页（原版「建议新来源/新问题」的落地版）。

**设计**：

- 不新建统计表：扫描近 30 天助手消息里的 `source` 围栏，提取 `docId` 计数
  （限量、可缓存），与文档标签聚簇结果求交；
- 命中次数 ≥ 3 且该簇无主题页覆盖 → `signals.ts` 增加一条
  「X 个高频问题还没有主题页」信号，action = `wiki_compile`；
- 复用现有编译建议（`clusterByTags` + `planClusterAction` 的 `new` 簇），只多一个热度权重。

#### P3-3 变更日志（可选，低优先）

- 复用 `DocumentRevision` + `AgentProposal` 生成「Wiki 变更」只读视图：
  本月新增/并入/转正/体检修复各多少；
- 不新建 `log.md` 页面，避免再引入一个人工要维护的文档。

---

## 六、数据与协议变更汇总

| 变更 | 类型 | 迁移方式 | 备注 |
| --- | --- | --- | --- |
| synthesis 部分唯一索引 | 手写 SQL | `prisma/sql/wiki-synthesis-unique.sql`，幂等 | Prisma 不支持 partial unique；`db:push` 仍禁用 |
| `Document.derivedHash` | Prisma 列（String 默认 `""`） | `db:migrate` 正式迁移 | 仅索引页使用，空值兼容旧数据 |
| `LintIssueKind` 增 `missing_link` / `conflict_suspect` / `page_schema` / `index_manual` | 代码类型 | 无迁移 | 报告与脚本同步分组 |
| `WikiUpsertMeta` 增 `needs_choice` / `conflicts` | 代码类型 | 无迁移 | `/api/chat` 状态帧可选透出 |
| `PackSource.full` | 代码类型 | 无 | 仅组包内部 |
| `UserPref` agent scope | 不改表 | 无 | 复用现有 JSON 偏好 |

**硬约束保持不变**：不新增检索设施、不新增向量存储、不引新依赖；
新增任何读路径仍必须过 `docVisibleWhere / loadVisibility` 可见性谓词。

---

## 七、兼容与回滚

- 每一批都能独立发布：P0 只改摄入与体检，不碰查询；P1 只新增索引页与校验；
  P2 改组包并有回归红线；P3 只加信号与偏好。
- `derivedHash` 为新增列、默认空：旧索引页首次重建会视为「未人改」，
  但为安全起见，首次上线只**生成新页**，不覆盖已存在的同名索引页；
- 部分唯一索引上线前先跑一次重复检测（复用 `findDuplicateTopics`），
  有冲突先人工合并，否则建索引会失败；
- 所有 LLM 相关改动都保留「失败静默、不阻断正文保存」的既有规矩。

---

## 八、明确不做

- 不引入图数据库 / 双时态图（Graphiti 路线），理由与 `上下文系统设计.md` 一致；
- 不引入 mem0 / Letta / Cognee 等记忆中间件；
- 不做自动裁决矛盾、自动覆盖人工结论；
- 不引入 frontmatter 与「schema 文件」作为第二事实来源（DB 列 + 提示词仍是唯一口径）；
- 不做逐块/逐句级的引用锚点（P0 只到段落级；更细粒度留到有真实需求再评估）。

---

## 九、验收清单

| 批次 | 验证命令 | 关键断言 |
| --- | --- | --- |
| P0 | `npx tsc --noEmit`、`pnpm verify` | 近似标题不新建；并发只一页；冲突标记不破坏块解析；lint 新规则用例 |
| P1 | 同上 + `npx tsx scripts/wiki-index-rebuild.ts` | 索引页幂等；人改冻结；删除同步；种子页过 schema 校验 |
| P2 | `pnpm verify`（context-inject 组） | 命中整页、未命中逐字节回归；预算不超 |
| P3 | `pnpm verify`（agent/signals 组） | 偏好开关生效；高频主题信号正确；无数据时不误报 |

另外：

- `pnpm wiki:lint` 在现有库上跑一遍，确认新增规则报告可读；
- 迁移在空库全量回放验证（沿用 `0_init` 基线与 `db:migrate` 口径）。

---

## 十、待确认决策

1. **矛盾处置方式**：推荐「页面内标记 + 不覆盖旧结论」（防幻觉优先）；
   是否接受标记行出现在正文里，还是只进 LINT 报告、正文不写？
2. **索引页标题与覆盖范围**：固定「知识库索引」是否合适？
   是否需要按分类生成多篇索引页（每类一篇）？
3. **索引页人改冻结**：一旦人工编辑就永久停止自动维护，还是提供「恢复自动维护」按钮？
4. **写入点触发时机**：索引页先手动/定时（P1 第一步），还是直接接到四个写入点（P1 第二步）？
5. **P0 范围**：先做 P0-1 + P0-3（低风险），还是把 P0-2 矛盾检测一起做？
6. **自动体检默认值**：默认开启（每周一跑一次，只产报告与提案）还是保持默认关闭、
   仅设置页可开？

---

## 十一、实施记录（2026-12-09）

### 11.1 已拍板决策

| 决策 | 结果 |
| --- | --- |
| 矛盾处置 | **页面内标记**：新结论照常写入，段末加「⚠ 与本文已有说法不一致，待确认」，同时进体检报告 |
| 索引页形态 | **单页固定标题**《知识库索引》；人工编辑后冻结，Wiki 首页「索引」按钮可确认后强制恢复 |
| P0 范围 | **完整 P0**（归并 + 事务/唯一索引 + 矛盾检测 + 两条 LINT 规则） |
| 自动体检 | **默认关 + 设置页开关**；`LOOM_AGENT_AUTO=1` 仍是部署总闸 |

### 11.2 分批提交

| 批次 | 提交 | 内容 |
| --- | --- | --- |
| 文档 | `43be727` | 方案与 AGENTS 索引 |
| P0 | `8bdf70e` | 标题归并、advisory lock、partial unique SQL、矛盾标记、缺失互链/疑似矛盾 |
| P1 | `7888b7c` | 索引页生成/维护/冻结、`derivedHash` 迁移、结构校验、重建 API/脚本/按钮 |
| P2 | `6d74377` | top1 编译页整页注入、`WIKI_MAX_DOCS`/`WIKI_NAV_THRESHOLD`、索引优先 |
| P3 | `6896845` | `agent` 偏好 scope、每周体检开关、高频引用信号、Message 索引 |

### 11.3 与方案的偏差（有意为之）

1. **P3-3 变更日志未做**：方案本身标为"可选、低优先"，本轮不做，避免再引入一个人工维护的视图；
2. **索引页不参与孤儿 / 语义 / 缺失互链规则**：派生目录没有标签与溯源是设计使然，
   不排除会让每篇索引页在体检里稳定制造 2–3 条噪音；反链列表同样排除索引页，
   否则每篇主题页的反链都会多一条「知识库索引」；
3. **P2-2 的实现是「索引页优先检索」**，没有额外生成一份"目录裁剪文本"：
   索引页本身就是目录，再抽一层目录属于重复表达；
4. **矛盾类型只落 `numeric / polarity / conclusion` 三类确定性信号**，
   不做语义裁决；`conclusion` 覆盖反义动作对（增加/减少、支持/反对等）；
5. **索引页首次上线不覆盖已有同名页**（无 `derivedHash` 视为旧页/人工页），
   需要用户点「索引」按钮并确认后才接管。

### 11.4 验证结果

- `npx tsc --noEmit`：通过；
- `pnpm verify`：76 个测试文件，仅 `verify/observability.test.ts` 的 pino-pretty
  用例在并行跑全量时偶发失败（单跑稳定通过，与本次改动无关，属既有并行抖动）；
- 新增用例：`wiki-conflict`、`wiki-index`、`wiki-maintenance` 三组，
  并扩充 `wiki-lint` / `context-inject`；
- 迁移：`20261209180000_document_derived_hash`、
  `20261209190000_message_role_created_idx`；手工 SQL
  `prisma/sql/wiki-synthesis-unique.sql` 仍按幂等脚本执行。

### 11.5 已知边界

- 近似标题候选最多看 200 篇 synthesis，个人规模足够；超出后需要换前缀索引/分页；
- 高频引用统计只扫最近 300 条助手消息、100 篇文档，是"提示"而非精确报表；
- 索引页整页注入按剩余预算 60% 截取，超长目录仍会截断（有「已截断」标记）。
