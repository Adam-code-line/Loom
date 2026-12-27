/**
 * 主题派生层（docs/04-知识区与Wiki/主题视图与分层知识图谱方案.md §4.10）。
 *
 * Wiki 首页与分层图谱的**唯一口径**：主题卡、分类、重要主题、待编译、
 * 未归档、相关主题全部从真实文档行现算，不新增 wiki 存储、不造假节点。
 *
 * 纯函数不碰 prisma——页面 RSC 与图谱 API 负责取数，这里只管派生。
 * 字段口径：
 *   - 强归属（已覆盖）= 主题页 `sourceDocIds` 指向的、仍存在的文档；
 *   - 弱归属（待并入）= 与正式主题页主题标签（排除伪标签「主题页」）有交集、
 *     但没被任何主题页声明为来源的正式文档；一篇文档只计入一个主主题；
 *   - 未归档 = 强/弱归属都不命中的正式文档；
 *   - 待编译 = 既有标签聚类（`lib/wiki/clustering.ts`）里还没有主题页覆盖的簇。
 *
 * JSON 列（tags / sourceDocIds）可能还是原始字符串，也允许调用方
 * 直接传数组——与 `lib/wiki/graph.ts` 的读法保持一致。
 * 标签口径：只读 `tags`（有效标签 = 人工 ∪ AI 自动采用，见
 * `docs/03-文档系统与协作/文档标签自动采用与主题编译联动方案.md`）。
 */

import {
  clusterByTags,
  MAX_CLUSTERS,
  MIN_CLUSTER_DOCS,
  normalizeClusterTag,
  type ClusterDoc,
} from "@/lib/wiki/clustering";
import {
  effectiveSources,
  planClusterAction,
  type TopicCandidate,
} from "@/lib/wiki/topic-duplication";
import { normalizeTag } from "@/lib/documents/tags";
import { markdownToPlainText } from "@/lib/format";

/** wiki_compile 产出主题页时固定追加的伪标签；它不参与分类与主题标签判断。 */
export const TOPIC_PSEUDO_TAG = "主题页";
/** 目录与标签都派生不出分类时的兜底分类。 */
export const UNCATEGORIZED_KEY = "uncategorized";
export const UNCATEGORIZED_NAME = "未分类";
/**
 * 一个来源都没有的主题页的独立桶（主流程审查 M13）。
 *
 * 与 `UNCATEGORIZED_KEY`（有来源但派生不出分类）分开：前者提示「这篇主题
 * 还没有来源」，后者提示「分类缺失」——也避免与 docKind 的「未分类」撞名。
 */
export const SOURCELESS_KEY = "sourceless";
export const SOURCELESS_NAME = "无来源";
/** 分类键前缀（唯一来源；索引树回填按前缀决定「可建索引」与「只复用」）。 */
export const FOLDER_CATEGORY_PREFIX = "folder:";
export const TAG_CATEGORY_PREFIX = "tag:";
/** 重要主题最多取几个（首页只展示前 3 个）。 */
export const IMPORTANT_TOPIC_LIMIT = 6;
/** 每张主题卡最多关联几个相关主题。 */
export const RELATED_TOPIC_LIMIT = 3;

export type TopicStatus = "ok" | "partial" | "stale" | "broken" | "empty";

export interface TopicDocInput {
  id: string;
  title: string;
  summary: string;
  docKind: string;
  inbox: boolean;
  folderId: string | null;
  pinned: boolean;
  tags: string | readonly string[];
  sourceDocIds: string | readonly string[];
  updatedAt: number;
}

export interface TopicPageInput extends TopicDocInput {
  /** 只为主题页查询；导语回退用，列表页不必全量取正文。 */
  content?: string;
}

export interface TopicCard {
  id: string;
  title: string;
  lead: string;
  status: TopicStatus;
  /** 仍然存在的来源文档 id（孤立引用已剔除）。 */
  sourceDocIds: string[];
  sourceCount: number;
  /**
   * 「待并入」：标签与本主题相关、但还没被声明为来源的正式文档。
   * 与 sourceDocIds 严格分开——弱相关只提示，不冒充已覆盖。
   */
  pendingMergeDocs: Array<{ id: string; title: string }>;
  pendingMergeCount: number;
  categoryKey: string;
  categoryName: string;
  pinned: boolean;
  relatedTopicIds: string[];
  updatedAt: number;
  /** 主题标签（人工 ∪ AI，已去伪标签、归一）。 */
  tags: string[];
  /**
   * 正式附图数（P3）：来源文档附图合计，0 = 不显示徽标。
   * 由应用层（`wiki/load.ts`）一次批量填充，纯函数不查库。
   */
  imageCount: number;
  /** 主题卡封面（P3）：优先有描述的图；null = 无图不占位（§6.1 不造假视觉）。 */
  imageCover: TopicImageCover | null;
}

export interface TopicImageCover {
  attachmentId: string;
  thumbUrl: string;
  width: number | null;
  height: number | null;
}

export interface TopicCategory {
  key: string;
  name: string;
  topicIds: string[];
  /** 该分类下的主题数。 */
  docCount: number;
}

export interface PendingTopic {
  tag: string;
  docIds: string[];
  docCount: number;
}

export interface UnfiledDoc {
  id: string;
  title: string;
  summary: string;
  /** 所在目录（根目录文档为 null）。 */
  folderId: string | null;
  /** 人工 ∪ AI 主题标签（已归一、去伪标签）。 */
  tags: string[];
  updatedAt: number;
}

export interface TopicIndex {
  topics: TopicCard[];
  draftTopics: TopicCard[];
  /**
   * 只有草稿主题覆盖、正式主题还没覆盖的标签（D9 / 主流程审查 M7）。
   * 这些标签不进 `pending`（不重复建议新建），建议条提示「已有草稿待转正」。
   */
  draftCoveredTags: string[];
  pending: PendingTopic[];
  unfiled: UnfiledDoc[];
  categories: TopicCategory[];
  /** 重要主题：pinned 优先，其次来源数，最多 6 个。 */
  importantTopicIds: string[];
  stats: {
    topicCount: number;
    draftCount: number;
    /** 强归属：被主题页 sourceDocIds 声明、且仍存在的正式文档数。 */
    coveredDocs: number;
    /** 弱归属（待并入）：标签相关但尚未声明为来源的正式文档数（按主主题去重）。 */
    pendingMergeDocs: number;
    totalDocs: number;
    pendingCount: number;
    unfiledCount: number;
    lastCompiledAt: number | null;
  };
}

export interface TopicIndexInput {
  /** 正式普通文档（不含主题页与索引页），用于覆盖、未归档、待编译。 */
  docs: TopicDocInput[];
  /**
   * 主题声明引用、但不在 `docs` 里的可见正式文档（共享来源）。
   * 只参与来源解析与状态判定，不进入主题成员、待并入与统计。
   */
  externalSources?: TopicDocInput[];
  /** 全部主题页（含 inbox 草稿），用于主题卡与标签覆盖判定。 */
  syntheses: TopicPageInput[];
  /** 正式索引页（v1 只用于目录占位与统计，不参与主题派生）。 */
  indexes: TopicDocInput[];
  folders: Array<{ id: string; name: string; parentId: string | null }>;
  /** 库里仍然存在的文档 id（孤立引用据此剔除）。 */
  existingDocIds: Set<string>;
  /** 主题页之间的 [[双链]]（DocumentLink 的 resolved 行，方向 source→target）。 */
  explicitLinks?: Array<{ sourceId: string; targetId: string }>;
  /**
   * 最近一次真实编译完成时间（取数层从 AgentTask 读，缺省 null）。
   * 不能用主题页 updatedAt 冒充——手工编辑主题页不等于编译过。
   */
  lastCompiledAt?: number | null;
  /**
   * 是否派生「待并入」（默认 true）。自动编译档位为「关闭」时传 false：
   * 关闭 = 连提示也不做（方案 §5.6），但来源声明本身照旧展示。
   */
  showPendingMerge?: boolean;
}

/* ------------------------------ 基础解析 ------------------------------ */

/** 安全解析 JSON 字符串数组；已是数组时原样过滤。 */
export function parseStringList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === "string");
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * 标签归一（唯一实现在 `documents/tags.ts`：trim + 去前导 `#` + 小写）。
 * 这里保留同名导出，既有调用点与回归不动。
 */
export { normalizeTag };

/** 文档的全部主题标签（有效标签，归一、去空、去伪标签）。 */
export function documentTopicTags(doc: Pick<TopicDocInput, "tags">): string[] {
  const set = new Set<string>();
  for (const raw of parseStringList(doc.tags)) {
    const tag = normalizeTag(raw);
    if (tag && tag !== TOPIC_PSEUDO_TAG) set.add(tag);
  }
  return [...set];
}

/** 主题页自己的主题标签（去伪标签）。 */
function topicTags(doc: TopicDocInput): string[] {
  return documentTopicTags(doc);
}

/** 文档的有效来源（去自引、去孤立，保持声明顺序）。 */
function validSourceIds(doc: TopicDocInput, existing: Set<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of parseStringList(doc.sourceDocIds)) {
    if (id === doc.id || seen.has(id) || !existing.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/* ------------------------------ 导语与状态 ------------------------------ */

/**
 * 正文第一个非标题段落（导语回退用）。
 * 跳过标题、围栏、表格、列表与引用——它们放进卡片导语不是"一段话"。
 */
function firstParagraph(content: string): string {
  const blocks = content.split(/\n\s*\n/);
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    if (/^(```|~~~|#{1,6}\s|\||>|[-*+]\s|\d+\.\s)/.test(trimmed)) continue;
    const plain = markdownToPlainText(trimmed, 400);
    if (plain) return plain;
  }
  return "";
}

/** 主题卡导语：摘要 → 正文第一段 → 占位。 */
export function topicLead(doc: TopicPageInput): string {
  const summary = doc.summary.trim();
  if (summary) return markdownToPlainText(summary, 120);
  const paragraph = firstParagraph(doc.content ?? "");
  return paragraph ? markdownToPlainText(paragraph, 120) : "待补充导语";
}

/**
 * 主题状态（单值；优先级 broken > empty > partial > stale > ok）。
 *
 * `empty` 的语义是「单薄」，不是「页面空白」：有效来源 ≤ 1 篇即命中，
 * 只有 1 篇来源的主题页同样返回 `empty`。UI 文案已按此口径叫「来源不足」
 * （TopicStatusMark）；内部值改名要动状态枚举与 UI 文案，随下一次主题页
 * 改版再动——这里只锁语义，防止有人按字面把 `<= 1` 改成 `=== 0`
 * （主流程审查 M12）。
 */
export function topicStatus(
  doc: TopicPageInput,
  sources: ReadonlyArray<{ updatedAt: number }>,
  existing: Set<string>,
): TopicStatus {
  const declared = parseStringList(doc.sourceDocIds).filter((id) => id !== doc.id);
  const broken = declared.some((id) => !existing.has(id));
  if (broken) return "broken";
  if (sources.length <= 1) return "empty";
  if (`${doc.title}${doc.summary}`.includes("部分完成")) return "partial";
  if (sources.some((source) => source.updatedAt > doc.updatedAt)) return "stale";
  return "ok";
}

/* ------------------------------ 分类 ------------------------------ */

export interface FolderRoot {
  id: string;
  name: string;
}

/** 目录 → 第一层目录（分类取根目录名；父节点缺失/成环时停在当前节点）。 */
function rootFolders(folders: TopicIndexInput["folders"]): Map<string, FolderRoot> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const cache = new Map<string, FolderRoot>();
  for (const folder of folders) {
    let current = folder;
    const seen = new Set<string>();
    while (current.parentId && byId.has(current.parentId) && !seen.has(current.id)) {
      seen.add(current.id);
      current = byId.get(current.parentId)!;
    }
    cache.set(folder.id, { id: current.id, name: current.name });
  }
  return cache;
}

/**
 * 目录 id → 根目录（唯一实现）。
 *
 * 自动归位要判断「主题所属根目录是否已有同名索引」，与分类派生共用这一份
 * 向上找根的规则；不允许在写路径里另写一套。
 */
export function resolveRootFolders(
  folders: TopicIndexInput["folders"],
): Map<string, FolderRoot> {
  return rootFolders(folders);
}

/** 分类派生：目录优先 → 来源文档高频标签 → 无来源 / 未分类。 */
function deriveCategory(
  doc: TopicDocInput,
  sources: readonly TopicDocInput[],
  folderRoots: Map<string, FolderRoot>,
  hasSources: boolean,
): { key: string; name: string } {
  const root = doc.folderId ? folderRoots.get(doc.folderId) : undefined;
  if (root) return { key: `${FOLDER_CATEGORY_PREFIX}${root.id}`, name: root.name };

  // 一个来源都没有：独立桶「无来源」（M13），与「未分类」（有来源但派生不出）分开。
  if (!hasSources) return { key: SOURCELESS_KEY, name: SOURCELESS_NAME };

  const frequency = new Map<string, number>();
  for (const source of sources) {
    for (const tag of documentTopicTags(source)) {
      frequency.set(tag, (frequency.get(tag) ?? 0) + 1);
    }
  }
  const best = [...frequency.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh"),
  )[0];
  if (best) return { key: `${TAG_CATEGORY_PREFIX}${best[0]}`, name: best[0] };

  return { key: UNCATEGORIZED_KEY, name: UNCATEGORIZED_NAME };
}

/**
 * 单篇文档的空间分类键（搜索按空间筛选文档时用）。
 *
 * 与主题分类共用「根目录优先 → 首个主题标签 → 未分类」的规则；
 * 主题按来源标签频次取最高，这里只有一篇文档，取归一化后的首个标签。
 * 不允许页面再手写一套 folder/tag 判断。
 */
export function documentCategoryKey(
  doc: { folderId: string | null; tags: string },
  folders: TopicIndexInput["folders"],
): string {
  const root = doc.folderId ? rootFolders(folders).get(doc.folderId) : undefined;
  if (root) return `${FOLDER_CATEGORY_PREFIX}${root.id}`;
  const tags = documentTopicTags(doc);
  return tags.length > 0 ? `${TAG_CATEGORY_PREFIX}${tags[0]}` : UNCATEGORIZED_KEY;
}

/* ------------------------------ 相关主题 ------------------------------ */

/** 两个主题页的相关度：共享来源 / 共享主题标签 / 显式双链。 */
function relateTopics(
  a: { id: string; sourceDocIds: string[]; tags: string[]; updatedAt: number },
  b: { id: string; sourceDocIds: string[]; tags: string[]; updatedAt: number },
  linked: boolean,
): number | null {
  const sourceSet = new Set(b.sourceDocIds);
  let sharedSources = 0;
  for (const id of a.sourceDocIds) if (sourceSet.has(id)) sharedSources += 1;
  const sourceRatio =
    a.sourceDocIds.length > 0 && b.sourceDocIds.length > 0
      ? sharedSources / Math.min(a.sourceDocIds.length, b.sourceDocIds.length)
      : 0;

  const tagSet = new Set(b.tags);
  const sharedTags = a.tags.filter((tag) => tagSet.has(tag)).length;

  // 门槛：共享来源比例 ≥ 0.2，或共享主题标签，或主题页之间写了双链。
  if (!(sourceRatio >= 0.2 || sharedTags > 0 || linked)) return null;
  return sharedSources * 2 + sharedTags + (linked ? 3 : 0);
}

/* ------------------------------ 待并入分配（纯函数，首页与主题页共用） ------------------------------ */

/**
 * 「待并入」分配：把标签相关但未被声明为来源的正式文档，指派到唯一主主题。
 *
 * 抽成纯函数是为了让派生与写入共用同一份排序规则：
 *   - `buildTopicIndex`（Wiki 首页 / 图谱）全量计算「待并入」；
 *   - `pickDeterministicMerges`（唯一命中直接补来源）只取严格唯一的第一名，
 *     并列时留给编译任务判断。
 *
 * 一篇文档只计入一个主主题（交集数 → 置顶 → 更新时间 → id），与 reader-tree 的
 * `pickPrimaryTopic` 同口径，避免同一篇文档在多张主题卡上重复计数。
 * 只增不写库——结果是派生的，调用方负责灌进卡片或返回给页面。
 */
export interface PendingMergeTopicRef {
  id: string;
  tags: string[];
  pinned: boolean;
  updatedAt: number;
}

export interface PendingMergeDocRef {
  id: string;
  title: string;
  tags: string | readonly string[];
}

export interface PendingMergeResult {
  /** topicId → 指派给它的待并入文档（保持 docs 输入顺序）。 */
  byTopic: Map<string, Array<{ id: string; title: string }>>;
  /** 所有被指派为待并入的文档 id（用于未归档统计去重）。 */
  weakCovered: Set<string>;
}

export function computePendingMerge(input: {
  docs: readonly PendingMergeDocRef[];
  topics: readonly PendingMergeTopicRef[];
  /** 已被任一主题页声明为来源的文档 id——这些不再进待并入。 */
  strongCovered: ReadonlySet<string>;
  /** 自动化档位为「关闭」时传 false：连提示也不派生。 */
  enabled: boolean;
}): PendingMergeResult {
  const byTopic = new Map<string, Array<{ id: string; title: string }>>();
  const weakCovered = new Set<string>();
  if (!input.enabled) return { byTopic, weakCovered };

  const topicsByTag = new Map<string, PendingMergeTopicRef[]>();
  for (const topic of input.topics) {
    for (const tag of topic.tags) {
      const list = topicsByTag.get(tag) ?? [];
      list.push(topic);
      topicsByTag.set(tag, list);
    }
  }

  for (const doc of input.docs) {
    if (input.strongCovered.has(doc.id)) continue;
    const docTags = documentTopicTags(doc);
    if (docTags.length === 0) continue;
    const hits = new Map<string, { topic: PendingMergeTopicRef; shared: number }>();
    for (const tag of docTags) {
      for (const topic of topicsByTag.get(tag) ?? []) {
        const hit = hits.get(topic.id);
        if (hit) hit.shared += 1;
        else hits.set(topic.id, { topic, shared: 1 });
      }
    }
    if (hits.size === 0) continue;
    const primary = [...hits.values()].sort(
      (a, b) =>
        b.shared - a.shared ||
        Number(b.topic.pinned) - Number(a.topic.pinned) ||
        b.topic.updatedAt - a.topic.updatedAt ||
        a.topic.id.localeCompare(b.topic.id),
    )[0];
    const list = byTopic.get(primary.topic.id) ?? [];
    list.push({ id: doc.id, title: doc.title });
    byTopic.set(primary.topic.id, list);
    weakCovered.add(doc.id);
  }
  return { byTopic, weakCovered };
}

/* ------------------------------ 主入口 ------------------------------ */

export function buildTopicIndex(input: TopicIndexInput): TopicIndex {
  const { docs, syntheses, indexes, folders } = input;
  const externalSources = input.externalSources ?? [];
  const explicitLinks = input.explicitLinks ?? [];
  // 外部来源也是「仍存在的文档」：来源数 / broken 判定必须认得它们。
  const existingDocIds = new Set([
    ...input.existingDocIds,
    ...externalSources.map((doc) => doc.id),
  ]);

  const docById = new Map(docs.map((doc) => [doc.id, doc]));
  const allById = new Map<string, TopicDocInput>([
    ...docs.map((doc) => [doc.id, doc] as const),
    ...syntheses.map((doc) => [doc.id, doc] as const),
    ...indexes.map((doc) => [doc.id, doc] as const),
    ...externalSources.map((doc) => [doc.id, doc] as const),
  ]);
  const foldersByRoot = rootFolders(folders);

  const published = syntheses.filter((doc) => !doc.inbox);
  const drafts = syntheses.filter((doc) => doc.inbox);

  const buildCard = (doc: TopicPageInput): TopicCard => {
    const sourceIds = validSourceIds(doc, existingDocIds);
    const sources = sourceIds
      .map((id) => allById.get(id))
      .filter((source): source is TopicDocInput => Boolean(source))
      .map((source) => ({ updatedAt: source.updatedAt }));
    const ownSources = sourceIds
      .map((id) => docById.get(id))
      .filter((source): source is TopicDocInput => Boolean(source));
    const category = deriveCategory(doc, ownSources, foldersByRoot, sourceIds.length > 0);
    return {
      id: doc.id,
      title: doc.title,
      lead: topicLead(doc),
      status: topicStatus(doc, sources, existingDocIds),
      sourceDocIds: sourceIds,
      sourceCount: sourceIds.length,
      pendingMergeDocs: [],
      pendingMergeCount: 0,
      categoryKey: category.key,
      categoryName: category.name,
      pinned: doc.pinned,
      relatedTopicIds: [],
      updatedAt: doc.updatedAt,
      tags: topicTags(doc),
      imageCount: 0,
      imageCover: null,
    };
  };

  const topics = published.map(buildCard).sort((a, b) => b.updatedAt - a.updatedAt);
  const draftTopics = drafts
    .map(buildCard)
    .sort((a, b) => b.updatedAt - a.updatedAt);

  // ── 相关主题（只连正式主题页）──
  const topicById = new Map(topics.map((card) => [card.id, card]));
  const linkedPairs = new Set(
    explicitLinks.map((link) => [link.sourceId, link.targetId].sort().join("|")),
  );
  for (const card of topics) {
    const scored: Array<{ id: string; score: number; updatedAt: number }> = [];
    for (const other of topics) {
      if (other.id === card.id) continue;
      const linked = linkedPairs.has([card.id, other.id].sort().join("|"));
      const score = relateTopics(card, other, linked);
      if (score === null) continue;
      scored.push({ id: other.id, score, updatedAt: other.updatedAt });
    }
    card.relatedTopicIds = scored
      .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
      .slice(0, RELATED_TOPIC_LIMIT)
      .map((item) => item.id);
  }

  // ── 分类导航（一个主题只归一个主分类）──
  const categories = new Map<string, TopicCategory>();
  for (const card of topics) {
    const category = categories.get(card.categoryKey) ?? {
      key: card.categoryKey,
      name: card.categoryName,
      topicIds: [],
      docCount: 0,
    };
    category.topicIds.push(card.id);
    category.docCount += 1;
    categories.set(card.categoryKey, category);
  }

  // ── 覆盖与未归档（只统计正式普通文档）──
  // 强归属（声明层）= 主题页 sourceDocIds 指向的正式文档；
  // 弱归属（待并入）= 标签与某个正式主题页相交、但没被任何主题页声明的文档。
  // 两者必须分开：从前把弱归属也算进 coveredDocs，于是「有主题页 + 新文档未并入」
  // 在数据上无法表达，首页看起来永远覆盖满了。
  const strongCovered = new Set<string>();
  for (const card of topics) {
    for (const id of card.sourceDocIds) {
      if (docById.has(id)) strongCovered.add(id);
    }
  }

  // 待并入分配抽成纯函数 computePendingMerge：首页与主题页取数共用同一份口径，
  // 避免「首页说待并入 1、主题页说 0」的漂移。这里只把结果灌回卡片。
  const { byTopic, weakCovered } = computePendingMerge({
    docs,
    topics: topics.map((card) => ({
      id: card.id,
      tags: card.tags,
      pinned: card.pinned,
      updatedAt: card.updatedAt,
    })),
    strongCovered,
    enabled: input.showPendingMerge !== false,
  });
  for (const card of topics) {
    card.pendingMergeDocs = byTopic.get(card.id) ?? [];
    card.pendingMergeCount = card.pendingMergeDocs.length;
  }

  const coveredIds = new Set([...strongCovered, ...weakCovered]);

  const unfiled: UnfiledDoc[] = docs
    .filter((doc) => !coveredIds.has(doc.id))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((doc) => ({
      id: doc.id,
      title: doc.title,
      summary: doc.summary,
      folderId: doc.folderId,
      tags: documentTopicTags(doc),
      updatedAt: doc.updatedAt,
    }));

  // ── 待编译（复用既有聚类口径；标签**或来源**已被主题页覆盖的簇都不再提示）──
  // D9（主流程审查 M7）：覆盖只认**正式**主题页——与 membership 的 inbox:false
  // 同口径；只有草稿主题时不算已覆盖，标签单独进 draftCoveredTags，
  // 建议条提示「已有草稿待转正」，不重复建议新建。
  //
  // 2026-12-25（主题页重复编译防护 §4.1 收尾）：覆盖不能只看标签——「体检」簇
  // 的三篇 analysis 已被《体检报告》声明为来源（两页标签不同），只按标签判断会
  // 永远把它列成「待生成」，点一次就重复编译一次。判据与编译素材 / 签收闸共用
  // `planClusterAction`（§7.2-14），簇成员按**全量**算（展示才截断）。
  const clusterDocs: ClusterDoc[] = docs.map((doc) => ({
    id: doc.id,
    title: doc.title,
    tags: [...parseStringList(doc.tags)],
    summary: doc.summary,
    updatedAt: doc.updatedAt,
  }));
  const topicCandidates: TopicCandidate[] = [...published, ...drafts].map((doc) => ({
    id: doc.id,
    title: doc.title,
    kind: doc.inbox ? "draft" : "page",
    sources: effectiveSources({
      sourceDocIds: parseStringList(doc.sourceDocIds),
      content: doc.content,
    }),
    tags: documentTopicTags(doc),
  }));
  const publishedTags = published.flatMap((doc) => [...parseStringList(doc.tags)]);
  const draftTags = drafts.flatMap((doc) => [...parseStringList(doc.tags)]);
  const publishedTagKeys = new Set(publishedTags.map(normalizeClusterTag).filter(Boolean));
  const draftTagKeys = new Set(draftTags.map(normalizeClusterTag).filter(Boolean));
  const pending: PendingTopic[] = clusterByTags(
    clusterDocs,
    MIN_CLUSTER_DOCS,
    MAX_CLUSTERS,
    Number.POSITIVE_INFINITY,
  )
    .filter((cluster) => {
      const key = normalizeClusterTag(cluster.tag);
      // 旧口径（标签命中）：这页会通过「待并入」吸收簇内文档，不再建议新建。
      if (publishedTagKeys.has(key) || draftTagKeys.has(key)) return false;
      // 新口径（来源命中）：某页已声明这批文档（≥80%）→ 只能并入，不新建。
      const plan = planClusterAction(
        cluster.docs.map((doc) => doc.id),
        topicCandidates,
        cluster.tag,
      );
      return plan.action === "new";
    })
    .map((cluster) => ({
      tag: cluster.tag,
      docIds: cluster.docs.map((doc) => doc.id),
      docCount: cluster.docs.length,
    }));
  const draftCoveredTags = [...draftTagKeys]
    .filter((tag) => !publishedTagKeys.has(tag))
    .sort((a, b) => a.localeCompare(b, "zh"));

  // ── 重要主题：置顶 → 来源数 → 更新时间 ──
  const importantTopicIds = [...topics]
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        b.sourceCount - a.sourceCount ||
        b.updatedAt - a.updatedAt ||
        a.id.localeCompare(b.id),
    )
    .slice(0, IMPORTANT_TOPIC_LIMIT)
    .map((card) => card.id);

  return {
    topics,
    draftTopics,
    draftCoveredTags,
    pending,
    unfiled,
    categories: [...categories.values()].sort((a, b) => {
      if (a.key === UNCATEGORIZED_KEY) return 1;
      if (b.key === UNCATEGORIZED_KEY) return -1;
      return b.docCount - a.docCount || a.name.localeCompare(b.name, "zh");
    }),
    importantTopicIds,
    stats: {
      topicCount: topics.length,
      draftCount: draftTopics.length,
      coveredDocs: strongCovered.size,
      pendingMergeDocs: weakCovered.size,
      totalDocs: docs.length,
      pendingCount: pending.length,
      unfiledCount: unfiled.length,
      lastCompiledAt: input.lastCompiledAt ?? null,
    },
  };
}
