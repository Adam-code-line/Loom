import { loadSourceImageBadges } from "@/lib/media/gallery";
import { prisma } from "@/lib/db";
import { parseStringArray } from "@/lib/db-mappers";
import { markdownToPlainText } from "@/lib/format";
import { getAgentPrefs } from "@/lib/preferences/server";

import { indexPageFreezeState } from "./index-status";
import { formalDocWhere, INDEX_DOC_KIND, mergedDocWhere, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { WIKI_INDEX_LIMITS, type WikiIndexTruncated } from "./limits";
import { applyResolvedSources, loadSourceDocIdsMap } from "@/lib/documents/sources";
import { loadExternalSourceDocs } from "./sources";
import {
  buildTopicIndex,
  type TopicCard,
  type TopicDocInput,
  type TopicIndex,
  type TopicPageInput,
} from "./topics";

/**
 * 主题数据的取数入口（Wiki 首页与图谱 API 共用）。
 *
 * 方案 §4.10 要求两个入口用同一份派生输出，避免"Wiki 首页说 5 篇、
 * 图谱说 6 篇"的口径漂移。这里只做取数与字段归一，派生仍归 `topics.ts`。
 */

export interface TopicIndexBundle {
  index: TopicIndex;
  /** 正式普通文档（不含主题页与索引页）。 */
  docs: TopicDocInput[];
  /** 全部主题页（含 inbox 草稿），带正文用于导语回退。 */
  syntheses: TopicPageInput[];
  /** 正式索引页。 */
  indexes: TopicDocInput[];
  /** 索引页目录（含生成时间与冻结状态，右栏维护区用）。 */
  indexPages: IndexPageEntry[];
  /** 主题页之间的 resolved 双链（方向 source→target）。 */
  topicLinks: Array<{ sourceId: string; targetId: string }>;
  /** 分类派生所需的目录（搜索按空间筛选文档时复用同一口径）。 */
  folders: Array<{ id: string; name: string; parentId: string | null }>;
  /** 哪些列表因上限被截断；UI 必须诚实标注，不能把数组长度当总数。 */
  truncated: WikiIndexTruncated;
}

/** 索引页在 Wiki 维护区的展示态。 */
export interface IndexPageEntry {
  id: string;
  title: string;
  /** 最后一次真实写入时间（人改过就是人改的时间）。 */
  updatedAt: number;
  /** 人工编辑过或旧页 → 自动维护已暂停。 */
  frozen: boolean;
  frozenReason: "edited" | "legacy" | null;
  /** 正文导语（P2 分区简介卡，D5：索引页正文即分区简介）。 */
  lead: string;
}

const SYNTHESIS_SELECT = {
  id: true,
  title: true,
  summary: true,
  content: true,
  docKind: true,
  inbox: true,
  folderId: true,
  pinned: true,
  tags: true,
  sourceDocIds: true,
  updatedAt: true,
} as const;

const DOC_SELECT = {
  id: true,
  title: true,
  summary: true,
  docKind: true,
  inbox: true,
  folderId: true,
  pinned: true,
  tags: true,
  sourceDocIds: true,
  updatedAt: true,
} as const;

/** 列表取数不拉正文：get_topic 只需要导语（摘要，缺失时才回退目标主题正文）。 */
const SYNTHESIS_META_SELECT = {
  id: true,
  title: true,
  summary: true,
  docKind: true,
  inbox: true,
  folderId: true,
  pinned: true,
  tags: true,
  sourceDocIds: true,
  updatedAt: true,
} as const;

/**
 * 索引页列表要多带两列：正文与 derivedHash 用来判「人改即冻结」。
 * 索引页通常只有一两篇，多拉正文的代价可以忽略；普通文档列表绝不这么查。
 */
const INDEX_SELECT = {
  ...DOC_SELECT,
  content: true,
  derivedHash: true,
} as const;

interface DocRow {
  id: string;
  title: string;
  summary: string;
  docKind: string;
  inbox: boolean;
  folderId: string | null;
  pinned: boolean;
  tags: string;
  sourceDocIds: string;
  updatedAt: Date;
}

function toInput(row: DocRow): TopicDocInput {
  return { ...row, updatedAt: row.updatedAt.getTime() };
}

export interface LoadTopicIndexOptions {
  /**
   * 首次回填 / 影子校验：读业务全集，不使用展示上限。
   * 页面仍走默认路径（带 take + truncated），不得用全集替代展示口径。
   */
  full?: boolean;
}

export async function loadTopicIndex(
  ownerId: string,
  opts: LoadTopicIndexOptions = {},
): Promise<TopicIndexBundle> {
  const [synthesisRowsRaw, docRowsRaw, indexRowsRaw, folderRows, lastCompile, prefs] =
    await Promise.all([
      prisma.document.findMany({
        where: { ownerId, docKind: TOPIC_DOC_KIND, ...mergedDocWhere() },
        orderBy: { updatedAt: "desc" },
        take: opts.full ? undefined : WIKI_INDEX_LIMITS.syntheses + 1,
        select: SYNTHESIS_SELECT,
      }),
    prisma.document.findMany({
      where: { ownerId, ...formalDocWhere() },
      orderBy: { updatedAt: "desc" },
      take: opts.full ? undefined : WIKI_INDEX_LIMITS.docs + 1,
      select: DOC_SELECT,
    }),
    prisma.document.findMany({
      where: { ownerId, inbox: false, docKind: INDEX_DOC_KIND },
      orderBy: { updatedAt: "desc" },
      take: opts.full ? undefined : WIKI_INDEX_LIMITS.indexes + 1,
      select: INDEX_SELECT,
    }),
    prisma.folder.findMany({
      where: { ownerId },
      orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, parentId: true },
    }),
    // 「最近编译」必须来自真实编译事件：手工编辑主题页不算编译过。
    prisma.agentTask.findFirst({
      where: { ownerId, kind: "wiki_compile", status: "done" },
      orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
      select: { finishedAt: true, createdAt: true },
    }),
    // 自动化档位（B6）：「关闭」时连「待并入」提示也不派生。
    getAgentPrefs(ownerId),
  ]);

  const synthesisRows = opts.full
    ? synthesisRowsRaw
    : synthesisRowsRaw.slice(0, WIKI_INDEX_LIMITS.syntheses);
  const docRows = opts.full ? docRowsRaw : docRowsRaw.slice(0, WIKI_INDEX_LIMITS.docs);
  const indexRows = opts.full
    ? indexRowsRaw
    : indexRowsRaw.slice(0, WIKI_INDEX_LIMITS.indexes);
  const truncated: WikiIndexTruncated = opts.full
    ? { syntheses: false, docs: false, indexes: false, topicLinks: false }
    : {
        syntheses: synthesisRowsRaw.length > WIKI_INDEX_LIMITS.syntheses,
        docs: docRowsRaw.length > WIKI_INDEX_LIMITS.docs,
        indexes: indexRowsRaw.length > WIKI_INDEX_LIMITS.indexes,
        topicLinks: false,
      };

  const synthesisIds = synthesisRows.map((row) => row.id);
  // 来源读路径先查关系表（R2）：成员以 DocumentSource 为准，顺序沿用 JSON；
  // 没有关系行的文档回落到 JSON（回填未覆盖 / 外部直写库）。
  const sourceMap = await loadSourceDocIdsMap(synthesisIds);
  const resolvedSynthesisRows = applyResolvedSources(
    synthesisRows,
    sourceMap,
    parseStringArray,
  );
  const explicitLinks =
    synthesisIds.length > 0
      ? await prisma.documentLink.findMany({
          where: {
            resolved: true,
            sourceId: { in: synthesisIds },
            targetId: { in: synthesisIds },
          },
          select: { sourceId: true, targetId: true },
          take: opts.full ? undefined : WIKI_INDEX_LIMITS.links + 1,
        })
      : [];
  truncated.topicLinks = opts.full
    ? false
    : explicitLinks.length > WIKI_INDEX_LIMITS.links;
  const limitedLinks = opts.full
    ? explicitLinks
    : explicitLinks.slice(0, WIKI_INDEX_LIMITS.links);

  const docs = docRows.map(toInput);
  const syntheses = resolvedSynthesisRows.map((row) => ({
    ...row,
    updatedAt: row.updatedAt.getTime(),
  }));
  const indexes = indexRows.map(toInput);
  // 共享来源：声明了、但不在自有文档集里的可见正式文档。
  // 只参与来源解析与状态判定，不进入主题成员 / 待并入 / 统计。
  const knownIds = new Set([
    ...synthesisIds,
    ...docRows.map((row) => row.id),
    ...indexRows.map((row) => row.id),
  ]);
  const declaredSourceIds = new Set<string>();
  for (const row of resolvedSynthesisRows) {
    for (const id of parseStringArray(row.sourceDocIds ?? "[]")) declaredSourceIds.add(id);
  }
  const externalSources = (await loadExternalSourceDocs(ownerId, [...declaredSourceIds], knownIds)).map(
    toInput,
  );
  const indexPages: IndexPageEntry[] = indexRows.map((row) => {
    const state = indexPageFreezeState(row);
    return {
      id: row.id,
      title: row.title,
      updatedAt: row.updatedAt.getTime(),
      frozen: state !== "ok",
      frozenReason: state === "ok" ? null : state,
      lead: markdownToPlainText(row.content, 220),
    };
  });
  const topicLinks = limitedLinks
    .filter((link): link is { sourceId: string; targetId: string } => link.targetId !== null)
    .map((link) => ({ sourceId: link.sourceId, targetId: link.targetId }));

  const index = buildTopicIndex({
    docs,
    externalSources,
    syntheses,
    indexes,
    folders: folderRows,
    existingDocIds: new Set([
      ...synthesisIds,
      ...docRows.map((row) => row.id),
      ...indexRows.map((row) => row.id),
      ...externalSources.map((row) => row.id),
    ]),
    explicitLinks: topicLinks,
    lastCompiledAt: lastCompile
      ? (lastCompile.finishedAt ?? lastCompile.createdAt).getTime()
      : null,
    showPendingMerge: prefs.autoCompile !== "off",
  });

  // P3：主题卡封面与图片数（正式文档、本人）。一次批量取，页面不再逐卡查库。
  const cards = [...index.topics, ...index.draftTopics];
  const cardSourceIds = [...new Set(cards.flatMap((card) => card.sourceDocIds))];
  if (cardSourceIds.length > 0) {
    const badges = await loadSourceImageBadges(ownerId, cardSourceIds);
    for (const card of cards) {
      card.imageCount = card.sourceDocIds.reduce(
        (sum, id) => sum + (badges.counts.get(id) ?? 0),
        0,
      );
      for (const sourceId of card.sourceDocIds) {
        const cover = badges.covers.get(sourceId);
        if (cover) {
          card.imageCover = cover;
          break;
        }
      }
    }
  }

  return {
    index,
    docs,
    syntheses,
    indexes,
    indexPages,
    topicLinks,
    folders: folderRows,
    truncated,
  };
}

/* ------------------------------ 知识区角标 ------------------------------ */

export interface KnowledgeBadges {
  /** 待签收提案数（左栏「任务台」角标）。 */
  pendingProposals: number;
  /** 收件箱草稿数（任务台收件箱整理的计数，仅用于提示文案）。 */
  inboxDrafts: number;
}

/**
 * 轻量角标取数（docs/04-知识区与Wiki/知识库左栏与搜索优化方案.md §四 P2）。
 *
 * 只查 2 个 count，不调用完整的 `loadAgentSignals`（后者还会做热点扫描等 6+ 查询）。
 * 所有知识区页面统一用它装配左栏，避免"有的页面有角标、有的没有"。
 */
export async function loadKnowledgeBadges(ownerId: string): Promise<KnowledgeBadges> {
  const [pendingProposals, inboxDrafts] = await Promise.all([
    prisma.agentProposal.count({ where: { ownerId, status: "pending" } }),
    prisma.document.count({ where: { ownerId, inbox: true } }),
  ]);
  return { pendingProposals, inboxDrafts };
}

/* ------------------------------ 单张主题卡（MCP get_topic） ------------------------------ */

export interface TopicLookup {
  /** 优先按 id；缺省时按标题精确匹配（唯一前缀兜底）。 */
  docId?: string;
  title?: string;
}

export interface TopicCardBundle {
  card: TopicCard;
  /** 来源文档标题（已剔除孤立引用与草稿来源）。 */
  sourceDocs: Array<{ docId: string; title: string; updatedAt: number }>;
  relatedTopics: Array<{ docId: string; title: string }>;
}

/** 入口只认正式主题页：草稿主题不可作为 get_topic 的入口（方案 §3.2.2）。 */
async function findTopicTarget(ownerId: string, lookup: TopicLookup) {
  // 被并页（重定向）不能当入口：它的身份已经归到目标页（合并方案 §4.5）。
  const base = { ownerId, docKind: TOPIC_DOC_KIND, inbox: false, ...mergedDocWhere() };
  if (lookup.docId) {
    return prisma.document.findFirst({
      where: { ...base, id: lookup.docId },
      select: SYNTHESIS_SELECT,
    });
  }
  const title = lookup.title?.trim();
  if (!title) return null;
  const exact = await prisma.document.findFirst({
    where: { ...base, title: { equals: title, mode: "insensitive" as const } },
    select: SYNTHESIS_SELECT,
  });
  if (exact) return exact;
  // 唯一前缀兜底：命中多篇时宁可返回 not_found，也不猜。
  const prefix = await prisma.document.findMany({
    where: { ...base, title: { startsWith: title, mode: "insensitive" as const } },
    take: 2,
    select: { id: true },
  });
  if (prefix.length !== 1) return null;
  return prisma.document.findFirst({
    where: { ...base, id: prefix[0].id },
    select: SYNTHESIS_SELECT,
  });
}

/**
 * 取一张主题卡（get_topic 用）。
 *
 * 派生仍走 `buildTopicIndex`（与 Wiki 首页/图谱同一口径），但取数做了裁剪：
 * 主题页列表不拉正文，只给目标主题带上 content，用于"摘要为空时回退导语"。
 * 视图口径与 /docs/wiki 一致（ownerId），共享文档不进入他人的主题卡。
 */
export async function loadTopicCard(
  ownerId: string,
  lookup: TopicLookup,
): Promise<TopicCardBundle | null> {
  const target = await findTopicTarget(ownerId, lookup);
  if (!target) return null;

  const [synthesisRows, docRows, indexRows, folderRows] = await Promise.all([
    prisma.document.findMany({
      where: { ownerId, docKind: TOPIC_DOC_KIND, ...mergedDocWhere() },
      orderBy: { updatedAt: "desc" },
      take: WIKI_INDEX_LIMITS.syntheses,
      select: SYNTHESIS_META_SELECT,
    }),
    prisma.document.findMany({
      where: { ownerId, ...formalDocWhere() },
      orderBy: { updatedAt: "desc" },
      take: WIKI_INDEX_LIMITS.docs,
      select: DOC_SELECT,
    }),
    prisma.document.findMany({
      where: { ownerId, inbox: false, docKind: INDEX_DOC_KIND },
      orderBy: { updatedAt: "desc" },
      take: WIKI_INDEX_LIMITS.indexes,
      select: DOC_SELECT,
    }),
    prisma.folder.findMany({
      where: { ownerId },
      orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, parentId: true },
    }),
  ]);

  // 目标可能不在最近一批主题页里：显式补进来，保证卡片一定能被找到。
  const allSynthesisRows = synthesisRows.some((row) => row.id === target.id)
    ? synthesisRows
    : [target, ...synthesisRows];
  // 与 loadTopicIndex 同一口径：关系表优先，缺失回落 JSON（R2）。
  const sourceMap = await loadSourceDocIdsMap(allSynthesisRows.map((row) => row.id));
  const resolvedSynthesisRows = applyResolvedSources(
    allSynthesisRows,
    sourceMap,
    parseStringArray,
  );
  const syntheses: TopicPageInput[] = resolvedSynthesisRows.map((row) => ({
    ...row,
    content: row.id === target.id ? target.content : undefined,
    updatedAt: row.updatedAt.getTime(),
  }));

  const synthesisIds = allSynthesisRows.map((row) => row.id);
  const explicitLinks =
    synthesisIds.length > 0
      ? await prisma.documentLink.findMany({
          where: {
            resolved: true,
            sourceId: { in: synthesisIds },
            targetId: { in: synthesisIds },
          },
          select: { sourceId: true, targetId: true },
          take: WIKI_INDEX_LIMITS.links,
        })
      : [];

  const docs = docRows.map(toInput);
  const indexes = indexRows.map(toInput);
  const knownIds = new Set([
    ...synthesisIds,
    ...docRows.map((row) => row.id),
    ...indexRows.map((row) => row.id),
  ]);
  const declaredSourceIds = new Set<string>();
  for (const row of resolvedSynthesisRows) {
    for (const id of parseStringArray(row.sourceDocIds ?? "[]")) declaredSourceIds.add(id);
  }
  const externalRows = await loadExternalSourceDocs(ownerId, [...declaredSourceIds], knownIds);
  const externalSources = externalRows.map(toInput);
  const index = buildTopicIndex({
    docs,
    externalSources,
    syntheses,
    indexes,
    folders: folderRows,
    existingDocIds: new Set([
      ...synthesisIds,
      ...docRows.map((row) => row.id),
      ...indexRows.map((row) => row.id),
      ...externalSources.map((row) => row.id),
    ]),
    explicitLinks: explicitLinks
      .filter((link): link is { sourceId: string; targetId: string } => link.targetId !== null)
      .map((link) => ({ sourceId: link.sourceId, targetId: link.targetId })),
  });

  const card = index.topics.find((item) => item.id === target.id);
  if (!card) return null;

  const titleById = new Map<string, { title: string; updatedAt: number }>();
  for (const row of [...docRows, ...indexRows, ...externalRows]) {
    titleById.set(row.id, { title: row.title, updatedAt: row.updatedAt.getTime() });
  }
  for (const row of syntheses) {
    // 草稿来源不对外（方案 §3.2.2：来源中的草稿文档不返回）。
    if (row.inbox) continue;
    if (!titleById.has(row.id)) titleById.set(row.id, { title: row.title, updatedAt: row.updatedAt });
  }

  return {
    card,
    sourceDocs: card.sourceDocIds.flatMap((id) => {
      const row = titleById.get(id);
      return row ? [{ docId: id, title: row.title, updatedAt: row.updatedAt }] : [];
    }),
    relatedTopics: card.relatedTopicIds.flatMap((id) => {
      const row = titleById.get(id);
      return row ? [{ docId: id, title: row.title }] : [];
    }),
  };
}

