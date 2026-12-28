import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { docVisibleWhere, type Visibility } from "@/lib/documents/access";
import { loadSourceDocIdsMap, resolveSourceDocIds } from "@/lib/documents/sources";
import { mergedDocWhere } from "@/lib/documents/taxonomy";
import {
  decodeGalleryCursor,
  encodeGalleryCursor,
  GALLERY_DEFAULT_THUMB_WIDTH,
  galleryImageUrl,
  galleryThumbUrl,
  type GalleryItem,
  type GalleryStats,
  type GalleryThumbWidth,
} from "@/lib/media/gallery-shared";
import { searchAllDocumentIds } from "@/lib/retrieval";
import { buildIndexPathsByDocId, type WikiIndexPathCrumb } from "@/lib/wiki/index-nav";
import { loadWikiIndexTree } from "@/lib/wiki/load-index-tree";

/**
 * 图片画廊读模型（docs/04-知识区与Wiki/图片画廊与对话图片引用方案.md §5.3）。
 *
 * **图片不是新实体**：这里只回答"文档附图怎么被浏览"，所有权限与结构口径复用
 * 现有表——附件行 → 文档可见性 → 统一索引树。页面、右栏、未来的 MCP 工具
 * 只能消费本模块，不得自己拼 Prisma 条件（AGENTS §7.2-14/15）。
 *
 * 三条实现约束：
 *   1. 权限谓词与附件读取路由一致（`docVisibleWhere` + `mergedDocWhere`）；
 *   2. `(createdAt, id)` keyset 游标，`total` 单独 count（不拿 take 结果当计数）；
 *   3. 搜索先命中文档 id 再与附件作用域求交，不为图片新造索引。
 */

/** 单页上限：瀑布流一屏 4 列 × 数行，再大首屏会卡。 */
export const GALLERY_PAGE_MAX = 60;
export const GALLERY_PAGE_DEFAULT = 40;

export interface GalleryScope {
  /** 可见性主体（P0 = 本人；`includeShared` 打开后才吃团队共享）。 */
  viewer: Visibility;
  /** 是否包含他人共享给我的文档里的图（P0 默认 false，与「我的文档」同口径）。 */
  includeShared?: boolean;
  /** 是否包含草稿：**默认为 true**——剪藏先入草稿，排除草稿会让画廊空掉（方案 §5.4）。 */
  includeDrafts?: boolean;
  q?: string;
  /** 来源：剪藏（clip）或其它（上传 / 人工文档配图）。 */
  source?: "clip" | "upload";
  tag?: string;
  docKind?: string;
  /** 已展开成"自己 + 子目录"的目录 id 列表；空 = 不限。 */
  folderIds?: string[] | null;
  /** 只看某篇文档的图（文档页「本文 N 张图」入口）。 */
  docId?: string;
  /** 只看某个主题页的来源文档附图（主题卡封面 / 图片数徽标点进来的入口）。 */
  topicId?: string;
  /** 索引分支：根索引 / 子索引文档 id（子树筛选，口径同「索引即分区」）。 */
  indexRootId?: string;
  /** 加入时间范围（附件 createdAt）。 */
  from?: Date;
  to?: Date;
  /** 只看缺描述的图（P3 体检「图片缺描述」入口；被拒绝的不算缺）。 */
  captionMissing?: boolean;
}

export interface GalleryPageOptions {
  cursor?: string | null;
  take?: number;
  sort?: "recent" | "oldest";
  /** 缩略图宽度档位（卡片 URL 用；详情大图始终是原图）。 */
  thumbWidth?: GalleryThumbWidth;
  /** 是否加载索引路径（知识区页面要，右栏不要）。 */
  withIndexPath?: boolean;
}

export interface GalleryPage {
  images: GalleryItem[];
  /** 当前筛选下的总张数（独立 count，不受 take 截断影响）。 */
  total: number;
  /** 下一页游标；null = 没有更多。 */
  nextCursor: string | null;
}

/** 卡片与详情共用的行字段（来源文档一并带出，避免 N+1）。 */
const GALLERY_SELECT = {
  id: true,
  mime: true,
  size: true,
  width: true,
  height: true,
  originalName: true,
  caption: true,
  captionEdited: true,
  captionRejected: true,
  createdAt: true,
  document: {
    select: {
      id: true,
      title: true,
      docKind: true,
      inbox: true,
      sourceType: true,
      sourceUrl: true,
    },
  },
} satisfies Prisma.DocumentAttachmentSelect;

type GalleryRow = Prisma.DocumentAttachmentGetPayload<{ select: typeof GALLERY_SELECT }>;

/** 查询词 → 命中文档 id 集；空结果显式返回空数组（不退化成"不限"）。 */
async function searchScopeDocIds(scope: GalleryScope): Promise<string[] | null> {
  const q = scope.q?.trim();
  if (!q) return null;
  return searchAllDocumentIds(q, {
    // 「含共享」时在"我的 + 共享给我的"全集里搜（与 AI 上下文注入同一谓词）；
    // 否则与列表一致只搜自己的文档。
    ...(scope.includeShared
      ? { visibility: scope.viewer }
      : { ownerId: scope.viewer.userId }),
    // 草稿口径与列表一致：默认排除草稿的检索命中只用于「仅正式」筛选。
    inbox: scope.includeDrafts === false ? false : undefined,
  });
}

/**
 * 索引子树里的文档 id 集（含根索引自身）。
 * 口径来自统一索引树 `pathByDocId`，不另写递归 SQL；根索引不存在时为空集
 * （页面已做 URL 合法化，走到这里说明该分区确实没有内容）。
 */
async function indexSubtreeDocIds(ownerId: string, rootId: string): Promise<Set<string>> {
  const tree = await loadWikiIndexTree(ownerId);
  if (!tree.nodeById.has(rootId)) return new Set();
  const ids = new Set<string>([rootId]);
  for (const [docId, path] of tree.pathByDocId) {
    if (path.includes(rootId)) ids.add(docId);
  }
  return ids;
}

/**
 * 作用域 → 文档 id 约束。
 *   - `hard`：索引分支等"必须在其中"的文档集（收窄，null = 不限）；
 *   - `qHits`：查询词命中的文档 id（与 caption 命中取并集）。
 * 两者分开：查询词是**并集**（文档标题 / 正文命中 ∪ 图片描述命中），
 * 索引分支是**交集**（分区内筛选），混在一起会把描述命中挤出分区。
 */
interface ScopeDocIds {
  hard: string[] | null;
  qHits: string[] | null;
}

/** 作用域 → 附件 where（不含游标）。 */
function buildWhere(
  scope: GalleryScope,
  docIds: ScopeDocIds,
  cursor: { createdAt: number; id: string } | null,
  sort: "recent" | "oldest",
): Prisma.DocumentAttachmentWhereInput {
  const docWhere: Prisma.DocumentWhereInput = {
    // 权限与附件读取路由同一谓词；默认只看自己的文档。
    ...(scope.includeShared ? docVisibleWhere(scope.viewer) : { ownerId: scope.viewer.userId }),
    // 被并主题页是重定向，不是知识实体：其附图也不进画廊。
    ...mergedDocWhere(),
    ...(scope.includeDrafts === false ? { inbox: false } : {}),
    ...(scope.tag ? { tags: { contains: `"${scope.tag}"` } } : {}),
    ...(scope.docKind ? { docKind: scope.docKind } : {}),
    ...(scope.folderIds && scope.folderIds.length > 0
      ? { folderId: { in: scope.folderIds } }
      : {}),
    ...(scope.source === "clip" ? { sourceType: "clip" } : {}),
    ...(scope.source === "upload" ? { sourceType: { not: "clip" } } : {}),
    ...(docIds.hard ? { id: { in: docIds.hard } } : {}),
  };

  const conditions: Prisma.DocumentAttachmentWhereInput[] = [
    // 空归属（草稿未落库的过渡态）不进画廊。
    { documentId: { not: null } },
    { document: docWhere },
  ];

  // 查询词：文档检索命中 ∪ 图片描述命中（P2 caption 进搜索）。
  const q = scope.q?.trim();
  if (q) {
    const match: Prisma.DocumentAttachmentWhereInput[] = [
      { caption: { contains: q, mode: "insensitive" } },
    ];
    if (docIds.qHits && docIds.qHits.length > 0) {
      match.push({ document: { id: { in: docIds.qHits } } });
    }
    conditions.push({ OR: match });
  }

  // 单篇文档过滤走外键列（命中 (documentId) 索引），不必再拼一层关系条件。
  if (scope.docId) conditions.push({ documentId: scope.docId });

  // 缺描述：人工拒绝过的不算（那是有意留空，不该反复提醒）。
  if (scope.captionMissing) {
    conditions.push({ caption: null }, { captionRejected: false });
  }

  if (scope.from || scope.to) {
    conditions.push({
      createdAt: {
        ...(scope.from ? { gte: scope.from } : {}),
        ...(scope.to ? { lte: scope.to } : {}),
      },
    });
  }

  if (cursor) {
    const createdAt = new Date(cursor.createdAt);
    conditions.push(
      sort === "oldest"
        ? {
            OR: [
              { createdAt: { gt: createdAt } },
              { createdAt, id: { gt: cursor.id } },
            ],
          }
        : {
            OR: [
              { createdAt: { lt: createdAt } },
              { createdAt, id: { lt: cursor.id } },
            ],
          },
    );
  }

  return { AND: conditions };
}

function toItem(
  row: GalleryRow,
  thumbWidth: GalleryThumbWidth,
  indexPath: WikiIndexPathCrumb[],
): GalleryItem | null {
  const doc = row.document;
  if (!doc) return null;
  return {
    attachmentId: row.id,
    imageUrl: galleryImageUrl(row.id),
    thumbUrl: galleryThumbUrl(row.id, thumbWidth),
    mime: row.mime,
    size: row.size,
    width: row.width,
    height: row.height,
    originalName: row.originalName,
    caption: row.caption,
    captionEdited: row.captionEdited,
    captionRejected: row.captionRejected,
    createdAt: row.createdAt.getTime(),
    docId: doc.id,
    docTitle: doc.title,
    docKind: doc.docKind,
    inbox: doc.inbox,
    sourceType: doc.sourceType,
    sourceUrl: doc.sourceUrl,
    indexPath,
  };
}

/** 索引路径（仅传入的 docId）：一次建树，页面与详情共用同一份口径。 */
async function loadIndexPaths(
  ownerId: string,
  docIds: readonly string[],
): Promise<Map<string, WikiIndexPathCrumb[]>> {
  const wanted = new Set(docIds);
  if (wanted.size === 0) return new Map();
  const tree = await loadWikiIndexTree(ownerId);
  const all = buildIndexPathsByDocId(tree);
  const picked = new Map<string, WikiIndexPathCrumb[]>();
  for (const [docId, crumbs] of all) {
    if (wanted.has(docId)) picked.set(docId, crumbs);
  }
  return picked;
}

/** 作用域 → 文档 id 约束（硬收窄 + 查询命中，口径见 ScopeDocIds）。 */
async function resolveScopeDocIds(scope: GalleryScope): Promise<ScopeDocIds> {
  const qHits = await searchScopeDocIds(scope);
  let hard: string[] | null = null;
  if (scope.indexRootId) {
    hard = [...(await indexSubtreeDocIds(scope.viewer.userId, scope.indexRootId))];
  }
  if (scope.topicId) {
    // 主题页的"图"= 它的来源文档附图（与来源数同口径：关系表优先、JSON 回落）。
    const sources = await loadTopicSourceDocIds(scope.topicId);
    hard = hard ? hard.filter((id) => sources.includes(id)) : sources;
  }
  return { hard, qHits };
}

/** 主题页的来源文档 id（只读口径；合并 / 可见性由调用方（页面）先校验）。 */
async function loadTopicSourceDocIds(topicId: string): Promise<string[]> {
  const row = await prisma.document.findUnique({
    where: { id: topicId },
    select: { sourceDocIds: true },
  });
  if (!row) return [];
  let jsonIds: string[] = [];
  try {
    const parsed = JSON.parse(row.sourceDocIds) as unknown;
    if (Array.isArray(parsed)) {
      jsonIds = parsed.filter((value): value is string => typeof value === "string");
    }
  } catch {
    // 坏 JSON 按空处理：关系表仍是权威来源。
  }
  const map = await loadSourceDocIdsMap([topicId]);
  return resolveSourceDocIds(jsonIds, map.get(topicId));
}

/** 一页图片（游标分页）。 */
export async function loadGalleryPage(
  scope: GalleryScope,
  options: GalleryPageOptions = {},
): Promise<GalleryPage> {
  const take = Math.min(Math.max(options.take ?? GALLERY_PAGE_DEFAULT, 1), GALLERY_PAGE_MAX);
  const sort = options.sort ?? "recent";
  const thumbWidth = options.thumbWidth ?? GALLERY_DEFAULT_THUMB_WIDTH;
  const cursor = decodeGalleryCursor(options.cursor ?? null);

  const docIds = await resolveScopeDocIds(scope);
  if (docIds.hard && docIds.hard.length === 0) return { images: [], total: 0, nextCursor: null };

  const where = buildWhere(scope, docIds, cursor, sort);
  const countWhere = buildWhere(scope, docIds, null, sort);
  const direction: Prisma.SortOrder = sort === "oldest" ? "asc" : "desc";

  const [rows, total] = await Promise.all([
    prisma.documentAttachment.findMany({
      where,
      orderBy: [{ createdAt: direction }, { id: direction }],
      // 多取一行判 hasMore，不额外 count 一次。
      take: take + 1,
      select: GALLERY_SELECT,
    }),
    prisma.documentAttachment.count({ where: countWhere }),
  ]);

  const hasMore = rows.length > take;
  const pageRows = hasMore ? rows.slice(0, take) : rows;
  const paths = options.withIndexPath
    ? await loadIndexPaths(
        scope.viewer.userId,
        pageRows.flatMap((row) => (row.document ? [row.document.id] : [])),
      )
    : new Map<string, WikiIndexPathCrumb[]>();

  const images: GalleryItem[] = [];
  for (const row of pageRows) {
    const docId = row.document?.id;
    const item = toItem(row, thumbWidth, docId ? (paths.get(docId) ?? []) : []);
    if (item) images.push(item);
  }

  const last = pageRows[pageRows.length - 1];
  return {
    images,
    total,
    nextCursor: hasMore && last
      ? encodeGalleryCursor({ createdAt: last.createdAt.getTime(), id: last.id })
      : null,
  };
}

/** 图库概览（右栏未选中时）：总数 + 剪藏 / 上传占比。 */
export async function loadGalleryStats(scope: GalleryScope): Promise<GalleryStats> {
  const docIds = await resolveScopeDocIds(scope);
  if (docIds.hard && docIds.hard.length === 0) return { total: 0, clip: 0, upload: 0 };

  const base = buildWhere(scope, docIds, null, "recent");
  const clipWhere: Prisma.DocumentAttachmentWhereInput = {
    AND: [base, { document: { sourceType: "clip" } }],
  };
  const [total, clip] = await Promise.all([
    prisma.documentAttachment.count({ where: base }),
    prisma.documentAttachment.count({ where: clipWhere }),
  ]);
  return { total, clip, upload: Math.max(0, total - clip) };
}

/** 单篇文档的图片数（文档页「本文 N 张图」入口；页面已做可见性校验）。 */
export async function loadDocumentImageCount(documentId: string): Promise<number> {
  return prisma.documentAttachment.count({
    where: { documentId, mime: { startsWith: "image/" } },
  });
}

/** `?doc=` 深链的标题（校验可见性；不可见 / 不存在返回 null，由页面回落到「全部」）。 */
export async function loadGalleryDocTitle(
  documentId: string,
  viewer: Visibility,
): Promise<{ id: string; title: string } | null> {
  const doc = await prisma.document.findFirst({
    where: { id: documentId, ...mergedDocWhere(), ...docVisibleWhere(viewer) },
    select: { id: true, title: true },
  });
  return doc ?? null;
}

/** 单张图（深链 / 详情）：与附件读取路由同一可见性谓词。 */
export async function loadGalleryItem(
  attachmentId: string,
  viewer: Visibility,
  options: { thumbWidth?: GalleryThumbWidth; withIndexPath?: boolean } = {},
): Promise<GalleryItem | null> {
  const row = await prisma.documentAttachment.findFirst({
    where: {
      id: attachmentId,
      documentId: { not: null },
      document: { ...mergedDocWhere(), ...docVisibleWhere(viewer) },
    },
    select: GALLERY_SELECT,
  });
  if (!row || !row.document) return null;
  const paths = options.withIndexPath
    ? await loadIndexPaths(viewer.userId, [row.document.id])
    : new Map<string, WikiIndexPathCrumb[]>();
  return toItem(
    row,
    options.thumbWidth ?? GALLERY_DEFAULT_THUMB_WIDTH,
    paths.get(row.document.id) ?? [],
  );
}

/* ------------------------- 主题 / 索引页封面与徽标 ------------------------- */
/** 封面候选张数上限：只用于"有没有一张好看的封面"，不参与计数（AGENTS §7.2-17）。 */
export const COVER_SCAN_LIMIT = 600;

export interface GalleryCover {
  attachmentId: string;
  thumbUrl: string;
  width: number | null;
  height: number | null;
}

export interface SourceImageBadges {
  /** 文档 id → 正式附图总数（独立 groupBy，不用 take 结果计数）。 */
  counts: Map<string, number>;
  /** 文档 id → 封面（优先有描述的，其次最新；扫描窗口内没有就缺省）。 */
  covers: Map<string, GalleryCover>;
}

/** 封面扫描结果：每文档计数 + 封面（优先有描述的）+ 出现顺序（最新在前）。 */
interface ImageCoverScan {
  counts: Map<string, number>;
  covers: Map<string, GalleryCover>;
  /** 文档在扫描结果中的出现顺序（= 该文档最新附图的时间降序，用于跨文档挑封面）。 */
  docOrder: string[];
}

/**
 * 批量扫"文档附图的计数与封面候选"（主题卡 / 索引子树共用一次实现）。
 *
 * 三条口径与画廊一致：正式文档（`inbox:false`）、排除被并页、只看本人。
 * 封面是**展示降级**：最近 `COVER_SCAN_LIMIT` 张里挑不到就不显示，不承诺全量。
 */
async function scanImageCovers(
  ownerId: string,
  docIds: readonly string[],
): Promise<ImageCoverScan> {
  const ids = [...new Set(docIds)];
  const scan: ImageCoverScan = { counts: new Map(), covers: new Map(), docOrder: [] };
  if (ids.length === 0) return scan;

  const where: Prisma.DocumentAttachmentWhereInput = {
    documentId: { in: ids },
    mime: { startsWith: "image/" },
    document: { ownerId, inbox: false, ...mergedDocWhere() },
  };

  const [groups, rows] = await Promise.all([
    prisma.documentAttachment.groupBy({
      by: ["documentId"],
      where,
      _count: { _all: true },
    }),
    prisma.documentAttachment.findMany({
      where,
      select: { id: true, documentId: true, width: true, height: true, caption: true },
      orderBy: { createdAt: "desc" },
      take: COVER_SCAN_LIMIT,
    }),
  ]);

  for (const group of groups) {
    if (group.documentId) scan.counts.set(group.documentId, group._count._all);
  }

  const newest = new Map<string, GalleryCover>();
  const captioned = new Map<string, GalleryCover>();
  for (const row of rows) {
    if (!row.documentId) continue;
    const cover: GalleryCover = {
      attachmentId: row.id,
      thumbUrl: galleryThumbUrl(row.id, 480),
      width: row.width,
      height: row.height,
    };
    if (!newest.has(row.documentId)) {
      newest.set(row.documentId, cover);
      scan.docOrder.push(row.documentId);
    }
    if (row.caption && !captioned.has(row.documentId)) captioned.set(row.documentId, cover);
  }
  for (const [docId, cover] of newest) {
    scan.covers.set(docId, captioned.get(docId) ?? cover);
  }
  return scan;
}

/** 批量取"来源文档"的图片数与封面候选（主题卡 / 索引页用）。 */
export async function loadSourceImageBadges(
  ownerId: string,
  docIds: readonly string[],
): Promise<SourceImageBadges> {
  const scan = await scanImageCovers(ownerId, docIds);
  return { counts: scan.counts, covers: scan.covers };
}

/**
 * 批量取"索引子树"的封面（分区门户瓦片 / 简介卡用）。
 *
 * 子树成员来自统一索引树（口径同 `indexSubtreeDocIds`），一次扫描后按子树聚合：
 * 取子树内最新的有描述封面，没有描述则退回最新一张；子树无图时缺省（不占位）。
 */
export async function loadIndexCovers(
  ownerId: string,
  indexIds: readonly string[],
): Promise<Map<string, GalleryCover>> {
  const ids = [...new Set(indexIds)];
  const result = new Map<string, GalleryCover>();
  if (ids.length === 0) return result;

  const tree = await loadWikiIndexTree(ownerId);
  const subtreeByIndex = new Map<string, Set<string>>();
  const allDocIds = new Set<string>();
  for (const indexId of ids) {
    const subtree = new Set<string>();
    if (tree.nodeById.has(indexId)) {
      subtree.add(indexId);
      for (const [docId, path] of tree.pathByDocId) {
        if (path.includes(indexId)) subtree.add(docId);
      }
    }
    subtreeByIndex.set(indexId, subtree);
    for (const docId of subtree) allDocIds.add(docId);
  }
  if (allDocIds.size === 0) return result;

  const scan = await scanImageCovers(ownerId, [...allDocIds]);
  for (const [indexId, subtree] of subtreeByIndex) {
    for (const docId of scan.docOrder) {
      if (!subtree.has(docId)) continue;
      const cover = scan.covers.get(docId);
      if (cover) {
        result.set(indexId, cover);
        break;
      }
    }
  }
  return result;
}

/** 单个文档的图片统计（体检「图片缺描述」用）。 */
export interface DocImageStats {
  total: number;
  uncaptioned: number;
}

/**
 * 批量取"文档正式附图的张数与缺描述张数"（P3 体检输入）。
 *
 * 口径与画廊一致：正式文档、排除被并页、只看本人；人工拒绝过的描述不计入
 * `uncaptioned`（那是有意留空，不该在体检里反复提示）。
 */
export async function loadUncaptionedImageCounts(
  ownerId: string,
  docIds: readonly string[],
): Promise<Map<string, DocImageStats>> {
  const ids = [...new Set(docIds)];
  const result = new Map<string, DocImageStats>();
  if (ids.length === 0) return result;

  const base: Prisma.DocumentAttachmentWhereInput = {
    documentId: { in: ids },
    mime: { startsWith: "image/" },
    document: { ownerId, inbox: false, ...mergedDocWhere() },
  };

  const [totalGroups, missingGroups] = await Promise.all([
    prisma.documentAttachment.groupBy({ by: ["documentId"], where: base, _count: { _all: true } }),
    prisma.documentAttachment.groupBy({
      by: ["documentId"],
      where: { ...base, caption: null, captionRejected: false },
      _count: { _all: true },
    }),
  ]);

  for (const group of totalGroups) {
    if (group.documentId) result.set(group.documentId, { total: group._count._all, uncaptioned: 0 });
  }
  for (const group of missingGroups) {
    if (!group.documentId) continue;
    const stats = result.get(group.documentId) ?? { total: 0, uncaptioned: 0 };
    stats.uncaptioned = group._count._all;
    result.set(group.documentId, stats);
  }
  return result;
}
