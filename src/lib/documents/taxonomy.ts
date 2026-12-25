import type { Prisma } from "@prisma/client";

/**
 * 文档分类的**唯一来源**（领域口径单一来源修复方案 P1）。
 *
 * 同一个业务概念在项目里有两种技术形态：
 *   - SQL 取数：`formalDocWhere()` / `publishedDocWhere()` / `briefDocWhere()` / `derivedDocWhere()`；
 *   - 已加载对象判断：`isFormalDoc()` / `isPublishedDoc()` / `isBriefDoc()` / `isDerivedDoc()`。
 *
 * 两种形态必须由同一组常量派生，并有等价性测试（`verify/doc-taxonomy.test.ts`）。
 * 禁止在页面、API、组件里再手写 `docKind: { notIn: [...] }`、「今日上下文」或
 * 「简报」标签判断——那正是之前《今日上下文》被反复算成待并入文档的根因。
 */

/**
 * 索引页的类型值（唯一来源）。
 *
 * 「索引页」是 Wiki 导航树的容器节点（`Wiki统一索引树方案.md` §6.2）：
 * 可以有子索引 / 主题，但不承担主题来源覆盖。调用点一律用
 * `docKind: INDEX_DOC_KIND` 或 `isIndexDoc(doc)`，禁止再写字面量。
 */
export const INDEX_DOC_KIND = "index";

/**
 * 主题页的类型值（唯一来源）。
 *
 * 「主题页」是跨 wiki / agent / 页面 / MCP 的业务概念，取值只能在 taxonomy 定义：
 * 调用点一律用 `docKind: TOPIC_DOC_KIND` 或 `isTopicDoc(doc)`，禁止再写字面量
 * （否则将来主题拆成两类或改名时，`tsc` 不会报错，只会静默漏判）。
 */
export const TOPIC_DOC_KIND = "synthesis";

/**
 * 画像页的类型值（唯一来源，批 5 A7「记忆即文档」）。
 *
 * 画像 = 用户自己维护的长期偏好 / 项目背景（「我的偏好」），是**普通文档**：
 * 可读、可改、可删、随全量导出带走；不建黑盒 memory store，也不做向量化隐形画像。
 * Agent 只读（改动走提案），因此它不在 `AUTO_DOC_KINDS` 里——语义生成永远不会
 * 把一篇普通文档改写成画像，也不会把画像改写回 note/analysis。
 */
export const PROFILE_DOC_KIND = "profile";

/** docKind 合法取值（"" = 未分类，DB 默认值）。 */
export const DOC_KINDS = [
  "note",
  "plan",
  "analysis",
  "reference",
  "session",
  PROFILE_DOC_KIND,
  INDEX_DOC_KIND,
  TOPIC_DOC_KIND,
  "brief",
] as const;
export type DocKind = (typeof DOC_KINDS)[number];

/** 类型展示文案（"" = 未分类）。穷尽映射：新增类型必须补文案（§7.2-16）。 */
export const DOC_KIND_LABELS: Record<DocKind | "", string> = {
  "": "未分类",
  note: "随手记",
  plan: "计划",
  analysis: "分析",
  reference: "资料",
  session: "会话整理",
  profile: "我的画像",
  index: "索引页",
  synthesis: "主题页",
  brief: "简报",
};

/** 任意类型值的展示文案：空值「未分类」，未知值退回原值（集中一处降级，§7.2-16）。 */
export function docKindLabel(kind: string | null | undefined): string {
  if (!kind) return DOC_KIND_LABELS[""];
  return (DOC_KIND_LABELS as Record<string, string>)[kind] ?? kind;
}

/** 语义生成可自动判定的类型（人工 / 流程设定的专门类型不在此列）。 */
export const AUTO_DOC_KINDS = ["note", "plan", "analysis", "reference", "session"] as const;

/** 编译知识：索引页与主题页。站内注入与 MCP 出口共用这一份。 */
export const COMPILED_DOC_KINDS = [INDEX_DOC_KIND, TOPIC_DOC_KIND] as const;

/**
 * 派生内容：索引页 / 主题页 / 每日简报本身都是生成物。
 * 不能作为主题页来源，也不该进编译素材。
 */
export const DERIVED_DOC_KINDS = [INDEX_DOC_KIND, TOPIC_DOC_KIND, "brief"] as const;

/**
 * 不作为编译素材 / 主题来源的类型：生成物 + 个人画像。
 *
 * 画像页是「关于我」的元数据，不是知识素材——把它当来源编译进主题页会把
 * 个人偏好混进知识结论。`formalDocWhere()` 与 `isFormalDoc()` 都排除它，
 * 于是「正式文档」仍是编译素材的唯一口径。
 */
export const NON_SOURCE_DOC_KINDS = [...DERIVED_DOC_KINDS, PROFILE_DOC_KIND] as const;

/**
 * 人工可设的 docKind（PATCH / 语义面板下拉）：语义五类 + 画像；清空 `""` = 未分类。
 *
 * 索引页 / 主题页 / 简报是流程产物（索引生成器、编译任务、简报任务），
 * 人工入口不提供（主流程审查 M3）——手造索引/主题会绕过「主题必须有来源」
 * 「索引只有一个入口」的生成约束。
 * 画像页必须由人设（A7：人改即冻结，Agent 只读），所以它在人工白名单里、
 * 不在语义自动分类的 `AUTO_DOC_KINDS` 里。
 */
export const MANUAL_DOC_KINDS = [...AUTO_DOC_KINDS, PROFILE_DOC_KIND] as const;

/**
 * Agent 提案可写的 docKind（主流程审查 M3）：全部类型去掉 `index`。
 *
 * `index` 只归索引生成器（ensureIndexPage）；`brief`（daily_brief）与
 * `synthesis`（wiki_compile）是 Agent 主线产出，必须保留。
 * 比 `MANUAL_DOC_KINDS` 宽是有意的：Agent 能产出的类型多于人工面板能选的。
 * 画像页保留在内是为了让「人工白名单 ⊆ Agent 白名单」这条不变量继续成立；
 * Agent 不会主动新建画像（它只读画像，改动走 edit_doc 提案）。
 */
export const AGENT_WRITABLE_DOC_KINDS = [
  ...AUTO_DOC_KINDS,
  PROFILE_DOC_KIND,
  TOPIC_DOC_KIND,
  "brief",
] as const;

/** 简报的约定标签：历史简报的 docKind 可能被改写，但标签仍在。 */
export const BRIEF_TAG = "简报";

/** 简报的约定标题前缀（今日上下文 YYYY-MM-DD）。 */
export const BRIEF_TITLE_PREFIX = "今日上下文";

/** 标签列的两种形态：DB 里的 JSON 字符串，或已解析的字符串数组。 */
export type DocTags = string | readonly string[] | null | undefined;

/** 把标签列归一成数组；坏 JSON 按空数组处理，不让分类判断抛错。 */
export function docTagList(tags: DocTags): string[] {
  if (!tags) return [];
  if (typeof tags !== "string") return tags.filter((tag): tag is string => typeof tag === "string");
  const raw = tags.trim();
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === "string")
      : [];
  } catch {
    return [];
  }
}

export function isCompiledDocKind(kind: string | null | undefined): boolean {
  return (COMPILED_DOC_KINDS as readonly string[]).includes(kind ?? "");
}

/** 是不是主题页（与 `docKind: TOPIC_DOC_KIND` 同一口径的内存形态）。 */
export function isTopicDoc(doc: { docKind: string | null | undefined }): boolean {
  return doc.docKind === TOPIC_DOC_KIND;
}

/** 是不是索引页（与 `docKind: INDEX_DOC_KIND` 同一口径的内存形态）。 */
export function isIndexDoc(doc: { docKind: string | null | undefined }): boolean {
  return doc.docKind === INDEX_DOC_KIND;
}

/**
 * 是不是「已并入其它页」的重定向页（合并方案 §4.5）。
 *
 * 被并页不删、正文不改，只置 `mergedIntoDocId`；它不是知识实体，任何列表 / 检索 /
 * 来源 / 导航都必须排除，否则会出现「已合并的空壳页」重新进入列表（§七-4）。
 */
export function isMergedDoc(doc: { mergedIntoDocId?: string | null }): boolean {
  return Boolean(doc.mergedIntoDocId);
}

/** 「未并入其它页」的统一 SQL 谓词：与 `isMergedDoc` 同一口径（§7.2-14）。 */
export function mergedDocWhere(): Prisma.DocumentWhereInput {
  return { mergedIntoDocId: null };
}

export function isDerivedDocKind(kind: string | null | undefined): boolean {
  return (DERIVED_DOC_KINDS as readonly string[]).includes(kind ?? "");
}

export interface DocClassificationLike {
  docKind: string | null;
  title?: string | null;
  tags?: DocTags;
}

/**
 * 一份文档是不是简报：显式类型 / 约定标题 / 约定标签，任一命中即可。
 *
 * 标题与标签兜底是为历史数据保留的：后台语义生成曾把 brief 改写成
 * note/analysis，只有标题和标签仍然可靠。
 */
export function isBriefDoc(doc: DocClassificationLike): boolean {
  if (doc.docKind === "brief") return true;
  if ((doc.title ?? "").startsWith(BRIEF_TITLE_PREFIX)) return true;
  return docTagList(doc.tags).includes(BRIEF_TAG);
}

/** 派生内容：索引页 / 主题页 / 简报。 */
export function isDerivedDoc(doc: DocClassificationLike): boolean {
  return isDerivedDocKind(doc.docKind) || isBriefDoc(doc);
}

/** 是不是画像页（与 `docKind: PROFILE_DOC_KIND` 同一口径的内存形态）。 */
export function isProfileDoc(doc: { docKind: string | null | undefined }): boolean {
  return doc.docKind === PROFILE_DOC_KIND;
}

/** 是不是「不作为编译素材」的类型（生成物 / 画像）。 */
export function isNonSourceDocKind(kind: string | null | undefined): boolean {
  return (NON_SOURCE_DOC_KINDS as readonly string[]).includes(kind ?? "");
}

/** 「正式文档」：非草稿 + 非生成物 + 非画像 + 未并入其它页，可作为编译素材与主题来源。 */
export function isFormalDoc(
  doc: DocClassificationLike & { inbox: boolean; mergedIntoDocId?: string | null },
): boolean {
  return !doc.inbox && !isDerivedDoc(doc) && !isProfileDoc(doc) && !isMergedDoc(doc);
}

/**
 * 「正式文档」的统一 SQL 谓词：非草稿 + 非生成物 + 非画像。
 *
 * 用 `NOT: { OR: [...] }` 表达「标签与标题都不命中」，避免 Prisma
 * `NOT` 数组在「任一」与「全部」语义上的歧义。
 */
export function formalDocWhere(): Prisma.DocumentWhereInput {
  return {
    inbox: false,
    docKind: { notIn: [...NON_SOURCE_DOC_KINDS] },
    mergedIntoDocId: null,
    NOT: {
      OR: [
        { tags: { contains: `"${BRIEF_TAG}"` } },
        { title: { startsWith: BRIEF_TITLE_PREFIX } },
      ],
    },
  };
}

/**
 * 「已转正」的 SQL 谓词：非草稿。
 *
 * 与 `formalDocWhere()` 的区别：已转正**包含**索引页 / 主题页 / 简报等派生内容，
 * 它回答的是"这份稿子离开草稿区没有"；正式文档还额外要求非派生内容。
 * 列表页、角标、目录计数都从这里取，不要在任何调用点手写 `inbox: false`。
 */
/**
 * 「已转正」的 SQL 谓词：非草稿，且未被并入其它页。
 *
 * 与 `formalDocWhere()` 的区别：已转正**包含**索引页 / 主题页 / 简报等派生内容，
 * 它回答的是"这份稿子离开草稿区没有"；正式文档还额外要求非派生内容。
 * 被并页虽然是已转正文档，但对任何列表 / 检索都不可见（合并方案 §4.5.8），
 * 所以 `mergedIntoDocId: null` 也在这里收口。
 * 列表页、角标、目录计数都从这里取，不要在任何调用点手写 `inbox: false`。
 */
export function publishedDocWhere(): Prisma.DocumentWhereInput {
  return { inbox: false, mergedIntoDocId: null };
}

/** 「已转正」的内存形态（与 `publishedDocWhere()` 同一口径）。 */
export function isPublishedDoc(doc: { inbox: boolean; mergedIntoDocId?: string | null }): boolean {
  return !doc.inbox && !isMergedDoc(doc);
}

/** 查简报的 SQL 谓词：新数据看 docKind，历史数据看标题与标签。 */
export function briefDocWhere(): Prisma.DocumentWhereInput {
  return {
    OR: [
      { docKind: "brief" },
      { title: { startsWith: BRIEF_TITLE_PREFIX } },
      { tags: { contains: `"${BRIEF_TAG}"` } },
    ],
  };
}

/** 查派生内容的 SQL 谓词：索引页 / 主题页 / 简报。 */
export function derivedDocWhere(): Prisma.DocumentWhereInput {
  return {
    OR: [
      { docKind: { in: [...DERIVED_DOC_KINDS] } },
      { title: { startsWith: BRIEF_TITLE_PREFIX } },
      { tags: { contains: `"${BRIEF_TAG}"` } },
    ],
  };
}

/* ------------------------- 收件箱来源分类（主流程审查 M10） ------------------------- */

/**
 * 收件箱草稿的来源：对话沉淀 / 网页剪藏 / 主题页草稿 / 其他。
 *
 * 收件箱是产品级漏斗入口，但过去所有草稿只以「AI 整理草稿」一档展示——
 * 剪藏待读和主题待转正的动作语义完全不同（前者是"去读"，后者是"去转正"）。
 * 判定唯一入口 `inboxSourceKind`，展示文案 `INBOX_SOURCE_LABELS` 穷尽映射，
 * 页面不得再按字段各写一套分类。
 */
export type InboxSourceKind = "conversation" | "clip" | "topic" | "other";

/** 分组展示顺序 = 漏斗顺序：对话产物 → 外部引入 → 待转正 → 兜底。 */
export const INBOX_SOURCE_KINDS = ["conversation", "clip", "topic", "other"] as const;

/** 穷尽映射：新增来源类型必须同时补文案（Record<Union> 编译把关，§7.2-16）。 */
export const INBOX_SOURCE_LABELS: Record<InboxSourceKind, string> = {
  conversation: "对话草稿",
  clip: "剪藏待读",
  topic: "主题待转正",
  other: "其他草稿",
};

export interface InboxSourceLike {
  docKind: string | null;
  sourceConversationId?: string | null;
  sourceType?: string | null;
  sourceUrl?: string | null;
}

/**
 * 草稿来源判定，优先级从高到低：
 *   1. 主题页草稿（docKind=synthesis）——动作是「转正」，与从哪来无关；
 *   2. 会话沉淀（有 sourceConversationId）；
 *   3. 外部引入（有 provenance：sourceType / sourceUrl）；
 *   4. 其他（手动新建等）。
 */
export function inboxSourceKind(doc: InboxSourceLike): InboxSourceKind {
  if (doc.docKind === TOPIC_DOC_KIND) return "topic";
  if (doc.sourceConversationId) return "conversation";
  if (doc.sourceType || doc.sourceUrl) return "clip";
  return "other";
}

/** 空的按来源计数（全量口径；页面不得用 take 后的列表长度代替）。 */
export function emptyInboxSourceCount(): Record<InboxSourceKind, number> {
  return { conversation: 0, clip: 0, topic: 0, other: 0 };
}

/**
 * 把 groupBy 聚合行按同一判定折成计数（SQL 与内存两种形态同源派生）。
 *
 * 行形状刻意收窄成"分类字段 + count"，不依赖 Prisma 类型：
 * `loadWorkOverview` 直接传 `{ ...row, count: row._count._all }`。
 */
export function countInboxByKind(
  rows: Iterable<{
    docKind: string | null;
    sourceConversationId?: string | null;
    sourceType?: string | null;
    sourceUrl?: string | null;
    count: number;
  }>,
): Record<InboxSourceKind, number> {
  const counts = emptyInboxSourceCount();
  for (const row of rows) counts[inboxSourceKind(row)] += row.count;
  return counts;
}
