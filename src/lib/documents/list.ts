import type { Prisma } from "@prisma/client";

import { toDocSummary } from "@/lib/db-mappers";
import { prisma } from "@/lib/db";
import { sharedWithMeWhere, type Visibility } from "@/lib/documents/access";
import {
  COMPILED_DOC_KINDS,
  docTagList,
  mergedDocWhere,
  publishedDocWhere,
  TOPIC_DOC_KIND,
} from "@/lib/documents/taxonomy";
import type { DocSummary } from "@/lib/documents/types";
import { searchAllDocumentIds, searchDocumentIds, type ChunkHit } from "@/lib/retrieval";

/**
 * 文档列表的共享读模型（领域口径单一来源修复方案 §5.3）。
 *
 * 页面只负责参数解析、布局与调度；**"什么是已转正 / 草稿 / 编译知识 / 草稿总数"
 * 只在这里回答一次**。路由与页面不得再自己拼 `inbox: false` 或
 * `findMany({ take }).length` 当计数（AGENTS §7.2 第 15、17 条）。
 */

/** 列表筛选条件：目录 / 标签 / 类型，检索与普通列表共用同一组条件。 */
export interface DocListScope {
  ownerId: string;
  /** 已展开成"自己 + 子目录"的目录 id 列表；null / 空数组 = 不限目录。 */
  folderIds?: string[] | null;
  /** 只看无文件夹（folderId 为空）；与 folderIds 互斥，调用方保证不同时传。 */
  unfiled?: boolean;
  /** 限定 id 集合（知识轴覆盖筛选等派生集合）；传空数组 = 命中 0 篇，不是不限。 */
  docIds?: string[];
  tag?: string;
  /** 文档类型（已由调用方校验过枚举），空 = 不限。 */
  docKind?: string;
  /** 按来源对话筛选（当前对话产出面板用；归属仍由 ownerId 收口）。 */
  sourceConversationId?: string;
}

/**
 * 目录 / 标签 / 类型条件（不含归属与草稿状态）。
 *
 * 标签必须带引号匹配：`tags` 是 JSON 字符串数组，不带引号时 `a` 会命中 `ab`。
 */
function scopeWhere(scope: DocListScope): Prisma.DocumentWhereInput {
  return {
    ownerId: scope.ownerId,
    // 被并页（重定向主题页）不是知识实体：连「含草稿」口径也要排除（合并方案 §4.5.8）。
    ...mergedDocWhere(),
    ...(scope.unfiled
      ? { folderId: null }
      : scope.folderIds && scope.folderIds.length > 0
        ? { folderId: { in: scope.folderIds } }
        : {}),
    ...(scope.tag ? { tags: { contains: `"${scope.tag}"` } } : {}),
    ...(scope.docKind ? { docKind: scope.docKind } : {}),
    ...(scope.sourceConversationId
      ? { sourceConversationId: scope.sourceConversationId }
      : {}),
    ...(scope.docIds ? { id: { in: scope.docIds } } : {}),
  };
}

/** 已转正文档（含索引页 / 主题页 / 简报，不含草稿）的完整 where。 */
export function publishedListWhere(scope: DocListScope): Prisma.DocumentWhereInput {
  return { ...scopeWhere(scope), ...publishedDocWhere() };
}

/** 草稿（inbox）的完整 where。 */
export function draftListWhere(scope: DocListScope): Prisma.DocumentWhereInput {
  return { ...scopeWhere(scope), inbox: true };
}

/** 草稿口径（主流程审查 M6）：默认不含草稿；显式 all 才把草稿也算进来。 */
export type DocListInboxScope = "exclude" | "all";

export interface DocListPageOptions {
  skip: number;
  take: number;
  /** `relevance` 只在有查询词时生效；无查询词一律按置顶 + 更新时间。 */
  sort?: "recent" | "relevance";
  /** 「检索范围」的唯一开关（M6）：路由不得再自己拼 `inbox` 条件。 */
  inbox?: DocListInboxScope;
}

export interface DocListPage {
  docs: DocSummary[];
  /** 命中总数（检索态是检索命中数，普通态是 count 结果）。 */
  total: number;
  /** 混合检索的命中片段：docId → 片段（列表行优先展示）。 */
  chunks?: Record<string, ChunkHit[]>;
}

/**
 * 已转正文档分页。
 *
 * 有查询词走分词 + 向量 RRF 融合（先拿有序 id 再取行，顺序不能丢）；
 * 没有则直接分页。两条路的总数口径一致：都是"当前筛选范围内、同一草稿口径"的文档。
 * 草稿口径由 `options.inbox` 显式决定（默认 exclude）。
 */
export async function loadDocListPage(
  scope: DocListScope,
  q: string,
  options: DocListPageOptions,
): Promise<DocListPage> {
  const inbox = options.inbox ?? "exclude";
  if (q) {
    const found = await searchDocumentIds(
      q,
      {
        ownerId: scope.ownerId,
        inbox: inbox === "all" ? undefined : false,
        folderIds: scope.folderIds ?? undefined,
        unfiled: scope.unfiled,
        docIds: scope.docIds,
        tag: scope.tag || undefined,
        docKind: scope.docKind || undefined,
      },
      { skip: options.skip, take: options.take, sort: options.sort ?? "recent" },
    );
    const rows = found.ids.length
      ? await prisma.document.findMany({ where: { id: { in: found.ids }, ownerId: scope.ownerId } })
      : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered = found.ids
      .map((id) => byId.get(id))
      .filter((row): row is (typeof rows)[number] => Boolean(row));
    return { docs: ordered.map(toDocSummary), total: found.total, chunks: found.chunks };
  }

  const where = inbox === "all" ? scopeWhere(scope) : publishedListWhere(scope);
  const [rows, total] = await Promise.all([
    prisma.document.findMany({
      where,
      orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
      skip: options.skip,
      take: options.take,
    }),
    prisma.document.count({ where }),
  ]);
  return { docs: rows.map(toDocSummary), total };
}

export interface DraftList {
  docs: DocSummary[];
  /** 草稿总数：单独 count，**不受 take 截断影响**。 */
  total: number;
  /** 列表是否被上限截断——截断必须让 UI 说清楚，不能悄悄少给。 */
  truncated: boolean;
}

const draftSearchWhere = (q: string): Prisma.DocumentWhereInput => ({
  OR: [
    { title: { contains: q, mode: "insensitive" as const } },
    { content: { contains: q, mode: "insensitive" as const } },
  ],
});

/**
 * 草稿列表 + 真实总数。
 *
 * 草稿只有几条，用 `contains` 就够：让它也走检索会让"命中 N 份"的口径变复杂。
 * 但"有几份草稿"必须来自 count——`take` 的结果不能当计数（AGENTS §7.2-17）。
 */
export async function loadDraftList(
  scope: DocListScope,
  q: string,
  take: number,
): Promise<DraftList> {
  const where: Prisma.DocumentWhereInput = {
    ...draftListWhere(scope),
    ...(q ? draftSearchWhere(q) : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.document.findMany({ where, orderBy: { updatedAt: "desc" }, take }),
    prisma.document.count({ where }),
  ]);
  return { docs: rows.map(toDocSummary), total, truncated: total > take };
}

/**
 * 标签筛选器的聚合（纯函数，便于单测）。
 *
 * 输入是「相同 tags 字符串 → 文档数」，展开成「标签 → 文档数」。
 * 坏 JSON 按空数组处理，与 `docTagList` 的降级一致。
 */
export function aggregateTagFacets(
  groups: ReadonlyArray<{ tags: string; count: number }>,
  limit = 16,
): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const group of groups) {
    for (const tag of docTagList(group.tags)) {
      counts.set(tag, (counts.get(tag) ?? 0) + group.count);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

/**
 * 标签筛选器：永远是"全部标签"，否则筛完一个标签，其它标签就消失了。
 *
 * 用 `groupBy(tags)` 让数据库先把相同标签串折叠（大量空标签文档会并成一行），
 * 再把重复标签的文档数累加——不把每条记录都搬到 Node 里。
 */
export async function loadTagFacets(
  ownerId: string,
  limit = 16,
): Promise<Array<[string, number]>> {
  const groups = await prisma.document.groupBy({
    by: ["tags"],
    where: { ownerId, ...publishedDocWhere() },
    _count: { _all: true },
  });
  return aggregateTagFacets(
    groups.map((group) => ({ tags: group.tags, count: group._count._all })),
    limit,
  );
}

/**
 * 目录角标 + 无文件夹数：与主列表同一口径（只数已转正）。
 *
 * 收窄到 `inbox: false` 是为了和左栏合计、右栏「N 篇」对得上；
 * 草稿本来就不归目录管。groupBy 的 null 桶就是无文件夹数，不多发一次 count。
 */
export async function loadFolderDocCounts(
  ownerId: string,
): Promise<{ byFolder: Record<string, number>; unfiled: number }> {
  const grouped = await prisma.document.groupBy({
    by: ["folderId"],
    where: { ownerId, ...publishedDocWhere() },
    _count: { _all: true },
  });
  const byFolder: Record<string, number> = {};
  let unfiled = 0;
  for (const item of grouped) {
    if (item.folderId) byFolder[item.folderId] = item._count._all;
    else unfiled += item._count._all;
  }
  return { byFolder, unfiled };
}

/** 编译知识两类的数量（索引页 / 主题页快捷筛选的角标）。 */
export async function loadCompiledKindCounts(ownerId: string): Promise<Map<string, number>> {
  const rows = await prisma.document.groupBy({
    by: ["docKind"],
    where: {
      ownerId,
      ...publishedDocWhere(),
      docKind: { in: [...COMPILED_DOC_KINDS] },
    },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.docKind, row._count._all]));
}

/**
 * 检索命中集与派生 id 集合求交（纯函数，便于单测）。
 * null = 无检索词（不限）；空数组 = 命中 0 篇，不得退化成"不限"。
 */
export function narrowDocIds(
  docIds: string[] | undefined,
  hitIds: string[] | null,
): string[] | undefined {
  if (!hitIds) return docIds;
  if (!docIds) return hitIds;
  const hits = new Set(hitIds);
  return docIds.filter((id) => hits.has(id));
}

export interface QuickFilterCounts {
  /** 类型行：忽略类型自身选择、吃其它全部筛选（faceted 语义）。 */
  byKind: Map<string, number>;
  /** 覆盖行：派生 id 集合 ∩ 其它筛选（含类型）。 */
  unfiled: number;
}

/**
 * 快捷筛选的 faceted 计数：角标必须等于"点进去能拿到几篇"，
 * 全局计数会在空组合下承诺有文档（看起来像加载失败）。
 * 检索词先走与主列表同一 where 拿全量命中集，再与两个计数口径求交。
 */
export async function loadQuickFilterCounts(
  scope: DocListScope,
  q: string,
  unfiledIds: string[],
): Promise<QuickFilterCounts> {
  const hitIds = q
    ? await searchAllDocumentIds(q, { ownerId: scope.ownerId, inbox: false })
    : null;
  const kindScope: DocListScope = {
    ...scope,
    docKind: undefined,
    docIds: narrowDocIds(scope.docIds, hitIds),
  };
  const unfiledScope: DocListScope = { ...scope, docIds: narrowDocIds(unfiledIds, hitIds) };
  const [kindRows, unfiled] = await Promise.all([
    prisma.document.groupBy({
      by: ["docKind"],
      where: { ...publishedListWhere(kindScope), docKind: { in: [...COMPILED_DOC_KINDS] } },
      _count: { _all: true },
    }),
    prisma.document.count({ where: publishedListWhere(unfiledScope) }),
  ]);
  return { byKind: new Map(kindRows.map((row) => [row.docKind, row._count._all])), unfiled };
}

export interface RecentTopicRow {
  id: string;
  title: string;
  updatedAt: Date;
}

/** 右栏「最近主题」：只取轻量行，不为此加载整套 TopicIndex。 */
export async function loadRecentTopics(ownerId: string, take = 3): Promise<RecentTopicRow[]> {
  return prisma.document.findMany({
    where: { ownerId, ...publishedDocWhere(), docKind: TOPIC_DOC_KIND },
    orderBy: { updatedAt: "desc" },
    take,
    select: { id: true, title: true, updatedAt: true },
  });
}

/**
 * 「与我共享」：授给我或我的团队、且不是我的文档（团队协作方案 §七）。
 * 接收者侧不落库任何东西，每次都是谓词现算。
 */
export async function loadSharedDocs(vis: Visibility, take = 20): Promise<DocSummary[]> {
  const rows = await prisma.document.findMany({
    where: { ...sharedWithMeWhere(vis), ...publishedDocWhere() },
    orderBy: { updatedAt: "desc" },
    take,
  });
  return rows.map(toDocSummary);
}

/** 来源会话标题：`sourceConversationId` 不是外键（定稿即断开），单独批量查一次。 */
export async function loadSourceTitles(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.conversation.findMany({
    where: { id: { in: ids } },
    select: { id: true, title: true },
  });
  return new Map(rows.map((row) => [row.id, row.title]));
}
