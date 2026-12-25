import { MAX_FULL_READ_DOCS } from "@/lib/documents/read";
import { WIKI_STRUCTURE_PROPOSAL_LIMITS } from "@/lib/wiki/limits";

import type { TaskBudget } from "./types";

/**
 * 任务定义注册表（docs/05-对话与Agent/Agent编排优化建议.md §5.1，B0）。
 *
 * 这个文件是**纯数据**（不 import prisma、不碰 IO），客户端与服务端都能 import：
 *   - 新增一个任务类型 = 在 TASK_KINDS 加值 + 在这里注册一个 `TaskDefinition`，
 *     再在 precompute.ts 补一条预计算分支；不再需要分别改 types / prompts /
 *     results / reports / chat-prompts / scheduler / cleanup / TaskComposer。
 *   - 工具的可见性、默认目标、玩法说明、预算、任务台卡片文案、结果文案、
 *     图标 key、自动入库报告、去重、定时、对话指令都从同一个对象派生，
 *     不会再出现"文档说有 search_docs、代码里没注册"的漂移。
 *
 * 与 types.ts 的关系：`TASK_KINDS` / `TaskKind` 定义在这里（纯类型），
 * types.ts 只保留其余类型与纯函数并 re-export 本文件派生视图。
 * definitions 对 types 只有 `import type`（运行时被擦除），不构成循环依赖。
 */

export const TASK_KINDS = [
  "inbox_triage",
  "lint_audit",
  "daily_brief",
  "wiki_compile",
  "wiki_organize",
  "custom",
] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/** 任务工具名（编译期挡住拼写漂移；新增工具先在这里加一项）。 */
export const AGENT_TOOL_NAMES = [
  "list_docs",
  "read_doc",
  "search_docs",
  "get_related",
  "propose_new_doc",
  "propose_merge",
  "propose_edit",
  "propose_tags",
  "propose_move",
  "propose_links",
  "propose_wiki_structure",
  "finish_task",
] as const;
export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number];

/** 收尾工具名：所有 kind 都必须有（没有它的任务不算完成）。 */
export const FINISH_TOOL: AgentToolName = "finish_task";
const FINISH = FINISH_TOOL;

/** 任务台模板卡的文案（null = 非模板，如 custom 走自由输入）。 */
export interface TaskCard {
  title: string;
  description: string;
}

/** 任务结果化文案（由 results.ts 消费）。 */
export interface TaskResultCopy {
  done: string;
  pending: string;
  docCta: string;
}

/** 任务图标 key（记录层只存 key；组件层映射到 LucideIcon）。 */
export type TaskIconKey = "inbox" | "lint" | "brief" | "compile" | "organize" | "custom";

/** 固定报告自动入库的 docKind 白名单（由 reports.ts 消费）。 */
export const AUTO_FILE_REPORT_DOC_KINDS = ["brief", "analysis"] as const;
export type AutoFileReportDocKind = (typeof AUTO_FILE_REPORT_DOC_KINDS)[number];

/** 定时调度描述（由 scheduler.ts 消费；ScheduledKind 从带 schedule 的定义派生）。 */
export interface TaskSchedule {
  cadence: "daily" | "weekly";
  /** weekly 时的星期（0=周日）；当前只用到周一。 */
  weekday?: number;
  /** 需要用户偏好门控时才触发（例如每周体检默认关）。 */
  prefsGate?: "autoLintWeekly";
}

export interface TaskDefinition {
  kind: TaskKind;
  /** 中文名（任务台 / 提示词共用）。 */
  label: string;
  /** 模板卡的默认目标；custom 必须由用户自己写。 */
  defaultGoal?: string;
  /** 玩法说明（进 system prompt；教模型怎么用工具、产出长什么样）。 */
  guide: string;
  /** 该 kind 允许的工具名子集（工具面隔离，方案 §六）。 */
  tools: readonly AgentToolName[];
  /** 默认预算（方案 §9-4 的口径，改这里就是改全局）。 */
  budget: TaskBudget;
  /** 任务台模板卡文案；null 表示不做模板卡（custom）。 */
  card: TaskCard | null;
  /** 派发入口跳对话时预填的用户指令（chat-prompts.ts 派生）。 */
  chatPrompt: string;
  /** 任务图标 key（task-kind-visual.ts 映射）。 */
  iconKey: TaskIconKey;
  /** 完成 / 待签收的结果化文案（results.ts 派生）。 */
  resultCopy: TaskResultCopy;
  /** 固定报告自动入库的 docKind；null = 不自动入库（reports.ts 派生）。 */
  autoFileReport: AutoFileReportDocKind | null;
  /** 是否按 owner+kind 在飞去重（queue / cleanup 的 DEDUPE_KINDS 由此派生）。 */
  dedupe?: true;
  /** 定时调度描述；不带则不定时（scheduler.ts 的 ScheduledKind 由此派生）。 */
  schedule?: TaskSchedule;
}

export const TASK_DEFINITIONS = {
  inbox_triage: {
    kind: "inbox_triage",
    label: "收件箱整理",
    defaultGoal:
      "整理我的收件箱草稿：为每篇建议标签与文件夹，必要时提出归并；跨篇重复只在总结里提示，不要自动合并。",
    chatPrompt: "帮我整理一下收件箱里的草稿，给它们建议标签与文件夹。",
    iconKey: "inbox",
    resultCopy: {
      done: "收件箱整理完成",
      pending: "整理建议待你签收",
      docCta: "查看文档",
    },
    autoFileReport: null,
    tools: [
      "list_docs",
      "read_doc",
      "search_docs",
      "get_related",
      "propose_new_doc",
      "propose_merge",
      "propose_tags",
      "propose_move",
      FINISH,
    ],
    budget: {
      scanLimit: 20,
      maxSteps: 10,
      maxTokens: 120_000,
      maxContextTokens: 20_000,
      maxCompletionTokens: 4_000,
      timeoutMs: 5 * 60_000,
    },
    card: {
      title: "整理收件箱",
      description:
        "为草稿建议标签与文件夹，必要时提出归并；全部以提案形式等你签收。",
    },
    guide: [
      "任务：整理收件箱（inbox 草稿）。你的产出是**待签收提案**，用户逐条签收后才落库——",
      "你不会直接修改任何文档正文。低风险标签追加与移动在用户开启自动生效时由工具直接落库（返回里会说明），",
      "不要在 finish_task 的 proposalIds 里重复列出已自动生效的动作。",
      "可用工具：list_docs（inboxOnly=true 只看草稿）、read_doc（先 outline/summary 省 token，",
      "确有必要再 full）、search_docs（按语义检索可见文档，找同主题/可归并的草稿）、",
      "get_related（看某篇草稿的相关文档）、propose_tags（只加标签；删除由用户手动做，不合适的标签写进总结）、propose_move（归文件夹）、",
      "propose_new_doc（把多篇草稿归并成一篇新文档的建议）、propose_merge（内容确实高度重复时提出合并，保留来源）、finish_task。",
      "工作要求：",
      "1. 每篇草稿最多 1–2 条提案，宁少勿滥；没把握的只写进总结，不硬凑提案；",
      "2. 标签用小写短词（2–6 个字），优先内容里能复用的主题词，不要复读 AI 标签；",
      "3. 文件夹（propose_move 的 folderId）只能用任务提示【可选文件夹】里的 id；都不合适就不提移动；",
      "4. 重复/相似草稿只在 finish_task 的 summary 里提示合并，不要自行归并；",
      "5. 最后必须 finish_task，proposalIds 填本次创建的全部提案 id。",
    ].join("\n"),
  },

  lint_audit: {
    kind: "lint_audit",
    label: "文档体检",
    defaultGoal:
      "体检我的知识库：按服务端给出的问题清单写一份体检报告，并为高置信问题提出修复提案（标签/文件夹/正文/双链）。",
    chatPrompt: "帮我给知识库做一次文档体检，出一份体检报告。",
    iconKey: "lint",
    resultCopy: {
      done: "体检已完成",
      pending: "体检报告待你签收",
      docCta: "查看报告",
    },
    autoFileReport: "analysis",
    dedupe: true,
    schedule: { cadence: "weekly", weekday: 1, prefsGate: "autoLintWeekly" },
    tools: [
      "list_docs",
      "read_doc",
      "search_docs",
      "get_related",
      "propose_new_doc",
      "propose_tags",
      "propose_move",
      "propose_links",
      "propose_edit",
      FINISH,
    ],
    // maxTokens 按累计输入+输出计：每步都会重发完整上下文，12 步的基线输入就接近 100k，
    // 再加上 read_doc 全文（每篇最多 20k 字符）会随步数重复计费，60k 只够 4 步左右。
    budget: {
      scanLimit: 200,
      maxSteps: 12,
      maxTokens: 200_000,
      maxContextTokens: 24_000,
      maxCompletionTokens: 8_000,
      timeoutMs: 5 * 60_000,
    },
    card: {
      title: "跑一次文档体检",
      description:
        "六类规则全库扫描（孤儿 / 语义 / 引用 / 幽灵双链 / 空壳与重复主题），产出体检报告与修复提案。",
    },
    guide: [
      "任务：文档体检。服务端已经跑完体检规则，并把**报告骨架**放在【体检报告骨架】里——",
      "统计表与问题清单可直接采用，你只需补一句话总评与「建议下一步」；",
      "**不要自己重算全部规则**，也不要用 read_doc 逐篇读全文去验证清单——骨架就是事实源。",
      "体检报告按设置自动入库为正式文档；修复提案等你逐条签收后才落库——你不会直接修改任何文档。",
      "**执行顺序（重要）**：第一步就用 propose_new_doc 落成《体检报告 YYYY-MM-DD》，",
      "之后预算还有富余再补少量修复提案。报告先落库，后续步骤即使超预算也不会白跑。",
      "产出两件东西：",
      "1. **《体检报告 YYYY-MM-DD》**：用 propose_new_doc 新建，docKind=analysis，tags 建议 [\"体检\"]；",
      "   按设置可能直接自动入库、否则成为待签收提案，以工具回执为准。",
      "   正文结构：一句话总评 → 按问题类型的统计表（markdown 表格）→ 按类型分组的问题清单",
      "   （每项：文档标题 / docId / 原因 / 建议动作）→ 结尾的「建议下一步」。",
      "   报告要能独立看懂——它是给人看的页面，不是控制台日志。库里没有问题也要如实写「本次体检未发现问题」。",
      "2. **高置信修复提案**（可选，宁少勿滥；每条都直接基于骨架里的清单，无需逐篇 read_doc）：",
      "   - 孤儿（无标签/未分类）→ propose_tags / propose_move（看清单即可提，不需要读正文）；",
      "   - 幽灵双链（[[X]] 解析不到）→ propose_edit（把死链改成正确标题或删掉）或 propose_new_doc（补建目标页）；",
      "   - 缺失互链（共享标签/向量近邻但正文没有互链）→ propose_links 补「## 相关主题」，不要直接改正文（不需要读全文）；",
      "   - 疑似矛盾（两篇文档对同一主题给出相反说法）→ 在报告里写明两处原文，可用 propose_edit 给其中一处补「待确认」标注；",
      "     **不要自行裁决谁对谁错**，也不要删掉任何一方的结论；",
      "   - 空壳主题页 / 重复主题页 → propose_links（相关主题互链）或 propose_edit（合并要点）；",
      "   - 语义过期不归你修（内容是好的，重生成即可）——只在报告里建议。",
      "read_doc 纪律：**只有写 propose_edit 时才允许 read_doc mode=full**（newContent 必须是全文）；",
      `本次任务最多完整读 ${MAX_FULL_READ_DOCS} 篇；同一篇不要重复读；不需要 edit 的文档一律不读全文。`,
      "写 propose_edit 之前必须先 read_doc mode=full 拿到完整正文：newContent 是**全文**，不是片段；",
      "每篇文档最多 1 条 edit 提案。修复提案只针对【体检报告骨架】里列出的文档。",
      "最后必须 finish_task，proposalIds 填本次创建的全部提案 id（自动入库的报告不是提案，不要写进去）。",
    ].join("\n"),
  },

  daily_brief: {
    kind: "daily_brief",
    label: "每日简报",
    defaultGoal:
      "生成今天的《今日上下文》：按服务端给出的素材整理最近值得关注的变更、待决问题与建议动作，编不出内容就如实说明。",
    chatPrompt: "帮我生成今天的上下文简报。",
    iconKey: "brief",
    resultCopy: {
      done: "今日简报已处理",
      pending: "今日简报待你签收",
      docCta: "阅读简报",
    },
    autoFileReport: "brief",
    dedupe: true,
    schedule: { cadence: "daily" },
    tools: ["list_docs", "read_doc", "search_docs", "get_related", "propose_new_doc", FINISH],
    budget: {
      scanLimit: 30,
      maxSteps: 12,
      maxTokens: 150_000,
      maxContextTokens: 20_000,
      maxCompletionTokens: 6_000,
      timeoutMs: 8 * 60_000,
    },
    card: {
      title: "生成今日上下文",
      description:
        "汇总近两天的文档变更、待签收提案与草稿，产出一篇《今日上下文》；没有新内容就如实说没有。",
    },
    guide: [
      "任务：每日简报。服务端已经扫描过近几天的变更、待签收提案与收件箱，并把**简报骨架**放在",
      "【今日简报骨架】里——清单可直接采用，你只需补总评与建议；**不要重新全面扫描**，",
      "只在需要确认细节时用 read_doc 抽查。",
      "你的产出是一份**《今日上下文 YYYY-MM-DD》**（用 propose_new_doc 新建，docKind=brief，",
      "tags 建议 [\"简报\"]）：按设置自动入库为正式文档、否则等你签收（以工具回执为准）。标题里的日期用素材开头的「今天」日期，",
      "不要自己推测日期。",
      "正文结构：",
      "1. **今天值得关注**：变更文档里的关键结论（引用真实标题 / docId，不许编造）；",
      "2. **待决问题**：3 条以内——来自待签收提案、收件箱草稿、或变更之间的明显矛盾，",
      "   没有就写「暂无待决问题」，不要凑数；",
      "3. **建议动作**：1–3 条可直接照做的（整理收件箱 / 跑体检 / 阅读某篇），写明理由；",
      "4. **相关文档**：列出引用到的文档（标题 + docId）。",
      "硬规矩：素材里一篇变更都没有、也没有待签收与草稿时，正文如实写",
      "「今天没有新的上下文」并说明原因，**绝对不要编造文档、问题或建议**。",
      "最后必须 finish_task，proposalIds 填本次创建的全部提案 id（自动入库的报告不是提案，不要写进去）。",
    ].join("\n"),
  },

  wiki_compile: {
    kind: "wiki_compile",
    label: "主题页编译",
    defaultGoal:
      "把我知识库里同主题的文档编译成主题页：素材已给出候选主题簇，优先做文档数最多的——已有主题页的并入，没有的新建；每条结论标注来源文档，预算内做不完就如实标部分完成。",
    chatPrompt: "帮我编译一下最近的同主题文档，生成或更新主题页。",
    iconKey: "compile",
    resultCopy: {
      done: "主题页编译已完成",
      pending: "主题页待你签收",
      docCta: "查看主题页",
    },
    autoFileReport: null,
    tools: [
      "list_docs",
      "read_doc",
      "search_docs",
      "get_related",
      "propose_new_doc",
      "propose_edit",
      FINISH,
    ],
    budget: {
      scanLimit: 200,
      maxSteps: 24,
      maxTokens: 200_000,
      maxContextTokens: 24_000,
      maxCompletionTokens: 8_000,
      timeoutMs: 15 * 60_000,
    },
    card: {
      title: "编译主题页",
      description:
        "把同标签的文档聚成主题簇编译成主题页：已有主题页的并入、没有的新建；每条结论带来源，预算不够就标「部分完成」。",
    },
    guide: [
      "任务：主题页编译。服务端已经把同主题的文档聚成候选簇，素材在【主题页编译素材】里——",
      "**不要自己重新聚类**，也不要把不同簇混成一篇。一次任务优先编译文档数最多的一个簇；",
      "预算还有富余再考虑下一个簇。",
      "你的产出是**待签收提案**（用户签收后才落库），先 read_doc 读簇内文档再动手：",
      "1. 逐篇 read_doc（先用 mode=summary 筛，值得引用的再 mode=full 拿细节）；需要补充相关文档时用 search_docs / get_related；",
      "2. 每个簇的【覆盖】行已经给出确定结论：命中已有主题页 → 用 propose_edit **并入**：",
      "   newContent 是并入后的完整正文（保留原主题页里人工写下的结论，不要删）；",
      "   sourceDocIds **必须**列出本次新增引用的文档（真实 docId，只增不减，不要删原有来源）——",
      "   漏传会导致来源数 / 知识树 / 索引页与正文脱节；",
      "   【覆盖】行命中「待签收提案」或「未转正草稿」→ 什么都不做（等签收 / 转正），禁止新建；",
      "3. 【覆盖】行显示没有主题页 / 提案 / 草稿命中 → 用 propose_new_doc 新建，docKind=synthesis，",
      "   sourceDocIds 填簇内被引用文档的真实 docId（至少 2 个），tags 用簇标签加 \"主题页\"。",
      "正文结构：一句话导语 → `## 结论`（分节结论，**每条结论后标注来源：[docId]**，",
      "不许出现素材里没有的 docId）→ `## 依据`（把结论对应的来源文档列成清单）→",
      "`## 待确认`（分节之间的分歧与读不到的细节）→ `## 相关主题` 用 [[双链]]。",
      "硬规矩：",
      "- 每条结论都必须能追溯到 sourceDocIds 里的文档，读不到的细节标「待确认」，绝对不要编造；",
      "- 素材里一个候选簇都没有时，如实说明「同主题文档不足 3 篇，暂不可编译」，不要硬凑；",
      "- 【覆盖】行已命中主题页的簇**禁止**用 propose_new_doc 新建重复页，只能并入；",
      "- 预算不够编译完整个簇时，用已读的文档先产出一篇**标注了覆盖范围**的主题页，",
      "  并在 finish_task 的 summary 里写「部分完成：待续主题 X」——不要假装完整；",
      "- 最后必须 finish_task，proposalIds 填本次创建的全部提案 id。",
    ].join("\n"),
  },

  wiki_organize: {
    kind: "wiki_organize",
    label: "整理索引结构",
    defaultGoal:
      "整理我的知识区索引结构：把未归入的主题放进合适的索引、纠正明显放错的层级，必要时提议新建少量索引；全部以一条结构调整提案等我签收。",
    chatPrompt: "帮我整理一下知识区的索引结构。",
    iconKey: "organize",
    resultCopy: {
      done: "索引结构整理完成",
      pending: "结构调整待你签收",
      docCta: "查看索引",
    },
    autoFileReport: null,
    tools: ["list_docs", "read_doc", "search_docs", "get_related", "propose_wiki_structure", FINISH],
    budget: {
      scanLimit: 200,
      maxSteps: 12,
      maxTokens: 100_000,
      maxContextTokens: 20_000,
      maxCompletionTokens: 6_000,
      timeoutMs: 5 * 60_000,
    },
    card: {
      title: "让 AI 整理索引",
      description:
        "把未归入的主题放进合适的索引、纠正明显错放的层级，未归入较多时建议新建少量索引；全部以一条结构调整提案等你签收。",
    },
    guide: [
      "任务：整理知识区的索引结构。服务端已经加载完整索引树，把**索引清单**与**未归入主题**",
      "放在【索引结构素材】里——只基于这份素材判断，不要臆造 id 或标题。",
      "你的产出是**一条**待签收的结构调整提案（propose_wiki_structure），用户整批签收后才落库；",
      "你不会直接移动或新建任何文档。",
      "工作要求：",
      "1. moves 只处理「放错位置 / 未归入」的主题：documentId 必须是素材里真实出现的主题 id，",
      "   parentId 必须是素材【索引清单】里的索引 id（放进根传 null）；不要在索引之间来回倒腾。",
      `2. creates 只在某个语义簇的未归入主题达到 ${WIKI_STRUCTURE_PROPOSAL_LIMITS.candidateMinTopics} 篇及以上时才考虑；标题用能概括该簇的短名词（≤ 20 字）；`,
      "   新建的索引 parentId 也只能是素材里的索引 id 或 null，不允许挂到本次新建的索引下。",
      "3. 标了 locked 的节点**不要动**（提案会跳过它，别浪费名额）。",
      `4. 规模上限：moves ≤ ${WIKI_STRUCTURE_PROPOSAL_LIMITS.maxMoves}、creates ≤ ${WIKI_STRUCTURE_PROPOSAL_LIMITS.maxCreates}；宁少勿滥，没有值得改的就如实说明并 finish_task。`,
      "5. 索引正文保持为空是设计：不要在提案里写索引正文，索引页的目录由统一树渲染。",
      "6. 最后必须 finish_task，proposalIds 填本次创建的提案 id（没有提案就传空数组并说明原因）。",
    ].join("\n"),
  },

  custom: {
    kind: "custom",
    label: "自定义任务",
    // custom 必须由用户写目标（defaultGoal 缺省）。
    // B3：custom 也允许产出提案（此前只读），这样文档页的「摘要 / 补链」等
    // 内联动作、以及用户自己的整理目标，都能落在提案制之内。
    chatPrompt: "帮我做一件事：",
    iconKey: "custom",
    resultCopy: {
      done: "任务已完成",
      pending: "产出待你签收",
      docCta: "查看产出",
    },
    autoFileReport: null,
    tools: [
      "list_docs",
      "read_doc",
      "search_docs",
      "get_related",
      "propose_new_doc",
      "propose_edit",
      "propose_tags",
      "propose_move",
      "propose_links",
      FINISH,
    ],
    budget: {
      scanLimit: 20,
      maxSteps: 10,
      maxTokens: 100_000,
      maxContextTokens: 20_000,
      maxCompletionTokens: 4_000,
      timeoutMs: 5 * 60_000,
    },
    card: null,
    guide: [
      "这是一个通用任务，按用户目标自由完成。可用工具：",
      "- list_docs：浏览可见文档清单（最近更新在前，最多 20 条）；",
      "- read_doc：精读单篇（mode=outline 看标题结构 / summary 看摘要 / full 读正文，长文可带 offset 续读）；",
      "- search_docs：按语义检索可见文档（比翻文档列表更准）；",
      "- get_related：看某篇文档的相关文档；",
      "- propose_new_doc / propose_edit / propose_tags / propose_move / propose_links：",
      "  需要改库时**只能产提案**，用户签收后才落库；propose_edit 的 newContent 必须是全文。",
      "- finish_task：结束时必须调用，汇报你做了什么。",
      "如果目标需要的内容在库里不存在，如实说明，不要编造；目标不需要改库就只读完成，不要硬凑提案。",
    ].join("\n"),
  },
} as const satisfies Record<TaskKind, TaskDefinition>;

/** 宽类型的定义视图（读可选字段时不做字面量联合收窄）。 */
const DEFS_BY_KIND: Record<TaskKind, TaskDefinition> = TASK_DEFINITIONS;

/** 取一个 kind 的定义（注册表覆盖全部 kind，直接索引）。 */
export function taskDefinition(kind: TaskKind): TaskDefinition {
  return DEFS_BY_KIND[kind];
}

/* ------------------------------ 派生视图（兼容既有 import） ------------------------------ */

export const KIND_LABELS: Record<TaskKind, string> = Object.fromEntries(
  TASK_KINDS.map((kind) => [kind, DEFS_BY_KIND[kind].label]),
) as Record<TaskKind, string>;

export const DEFAULT_GOALS: Partial<Record<TaskKind, string>> = Object.fromEntries(
  TASK_KINDS.filter((kind) => DEFS_BY_KIND[kind].defaultGoal).map((kind) => [
    kind,
    DEFS_BY_KIND[kind].defaultGoal,
  ]),
) as Partial<Record<TaskKind, string>>;

export const DEFAULT_BUDGETS: Record<TaskKind, TaskBudget> = Object.fromEntries(
  TASK_KINDS.map((kind) => [kind, DEFS_BY_KIND[kind].budget]),
) as Record<TaskKind, TaskBudget>;

export const TOOLS_BY_KIND: Record<TaskKind, readonly string[]> = Object.fromEntries(
  TASK_KINDS.map((kind) => [kind, DEFS_BY_KIND[kind].tools]),
) as Record<TaskKind, readonly string[]>;

/** 需要按 owner + kind 在飞去重的任务类型（简报 / 体检），由定义派生唯一一份。 */
export const DEDUPE_KINDS: readonly TaskKind[] = TASK_KINDS.filter(
  (kind) => DEFS_BY_KIND[kind].dedupe === true,
);

/** 带定时调度的任务类型（ScheduledKind 从定义的 schedule 字段派生）。 */
export type ScheduledKind = {
  [K in TaskKind]: (typeof TASK_DEFINITIONS)[K] extends { schedule: TaskSchedule } ? K : never;
}[TaskKind];

export const SCHEDULED_KINDS: readonly ScheduledKind[] = TASK_KINDS.filter(
  (kind): kind is ScheduledKind => DEFS_BY_KIND[kind].schedule !== undefined,
);
