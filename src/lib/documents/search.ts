import { Prisma } from "@prisma/client";

import { embedText, embeddingAvailable } from "@/lib/context/embedding";
import { searchChunkVectors, type ChunkHit } from "@/lib/context/vector-store";
import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";
import { uniqueTokens } from "@/lib/search/tokenize";
import { docVisibleSql, type Visibility } from "@/lib/documents/access";

/**
 * 文档检索（服务端）。
 *
 * 为什么必须走原生 SQL：Prisma 的 `contains` 是 ILIKE 全表扫，排不了相关度；
 * 而 `ts_rank` / `plainto_tsquery` 在 Prisma Client 里没有对应 API
 * （预览特性 `fullTextSearchPostgres` 不支持中文切词，也不该为它开 preview）。
 *
 * 中文怎么切：**应用侧切好再写库**（`searchText` 列），SQL 里只用 `simple` 配置。
 * PG 自带分词按空白切，中文整段会被当成一个词，等于没切。装 zhparser 是部署负担。
 *
 * 两个 SQL 表达式必须与 `prisma/sql/doc-search-index.sql` 里的**逐字一致**
 * （`'simple'::regconfig` 不能省），否则规划器用不上那条 GIN 索引。
 */

export interface DocSearchFilters {
  /** 归属过滤：传了就只搜这个用户的文档（上线前准备方案 §1.3）。
   *  个人列表（/docs 主列表、草稿）用它——共享文档不混进个人整理视图。 */
  ownerId?: string;
  /**
   * 共享可见集过滤（团队协作方案 §四/§八）：传了就**取代** ownerId——
   * 在"我的 + 共享给我的"全集里搜，谓词进 SQL（topK/count 在可见集内取满）。
   * AI 上下文注入链用它；个人浏览不用。
   */
  visibility?: Visibility;
  inbox?: boolean;
  /** 已展开成"自己 + 子目录"的 id 列表；空数组表示不限。 */
  folderIds?: string[];
  /** 只搜无文件夹（folderId 为空）；与 folderIds 互斥，调用方保证。 */
  unfiled?: boolean;
  /** 限定 id 集合（派生覆盖集合）；空数组 = 命中 0 篇，不是不限。 */
  docIds?: string[];
  tag?: string;
  /** 文档类型过滤（智库实施方案 任务 0.1b）：精确等于，不合法值由调用方挡。 */
  docKind?: string;
  /** 多类型过滤（智库实施方案 任务 0.2）：编译知识两级一起查时用，空数组/缺省不限。 */
  docKindIn?: string[];
  /** 只保留该时刻之后更新的文档（MCP 外部的增量拉取用；调用方负责把日期解析成 Date）。 */
  updatedAfter?: Date;
}

export interface DocSearchOptions {
  skip: number;
  take: number;
  /** `recent` = 最近修改优先（默认）；`relevance` = 相关度优先。 */
  sort?: "recent" | "relevance";
}

export interface DocSearchResult {
  ids: string[];
  total: number;
  /**
   * 命中片段（P1 混合检索）：docId → 片段（按相似度降序，每篇最多 2 段）。
   * 仅 `sort=relevance` 且向量路有结果时返回；词法-only / recent 时不带。
   */
  chunks?: Record<string, ChunkHit[]>;
}

/** 无意义的查询（全是单字/标点）直接返回空，不发 SQL。 */
export function searchTokens(query: string): string {
  return uniqueTokens(query).join(" ");
}

/* --------------------------- 混合检索（P1 §4.3） --------------------------- */

/** 词法路进融合的条数：多取一些再融合，翻页 beyond 这个池子的排序退回词法序。 */
const FUSION_POOL = 50;
/** 向量路 chunk topK。 */
const VECTOR_K = 40;
/** RRF 常数（Cormack et al. 2009 的默认值，§4.4 参考项）。 */
const RRF_K = 60;
/** 每篇文档带几段命中片段（上下文包 / 搜索结果定位用）。 */
const CHUNKS_PER_DOC = 2;

/**
 * RRF 融合：两路各自的（docId → 名次）按 1/(k+rank) 加和。
 * 纯函数可测——融合不依赖任何 IO。
 */
export function fuseRanks(
  lexical: string[],
  vector: string[],
): Array<{ id: string; score: number }> {
  const scores = new Map<string, number>();
  const add = (id: string, rank: number) => {
    scores.set(id, (scores.get(id) ?? 0) + 1 / (RRF_K + rank));
  };
  lexical.forEach((id, index) => add(id, index + 1));
  vector.forEach((id, index) => add(id, index + 1));
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score);
}

/** 向量路：查询文本 → chunk topK → 文档级聚合（docId 按最佳片段名次排序）。 */
async function vectorDocRanking(
  query: string,
  vis: Visibility,
): Promise<{ docIds: string[]; hits: Map<string, ChunkHit[]> }> {
  if (!embeddingAvailable()) return { docIds: [], hits: new Map() };
  let queryVector: number[];
  try {
    queryVector = await embedText(query);
  } catch (e) {
    logEvent("context.vector_fallback", {
      stage: "embed_query",
      reason: (e as Error).message.slice(0, 160),
    });
    return { docIds: [], hits: new Map() };
  }
  const chunkHits = await searchChunkVectors(queryVector, vis, VECTOR_K);
  const hits = new Map<string, ChunkHit[]>();
  for (const hit of chunkHits) {
    const list = hits.get(hit.documentId) ?? [];
    list.push(hit);
    hits.set(hit.documentId, list);
  }
  // 文档级聚合：片段最高分代表文档名次（§4.3：用户心智里搜到的是"那篇文档"）。
  const docIds = [...hits.keys()].sort(
    (a, b) => Math.max(...hits.get(b)!.map((h) => h.score)) - Math.max(...hits.get(a)!.map((h) => h.score)),
  );
  return { docIds, hits };
}

/**
 * 筛选条件（与查询词无关）：可见性 / 草稿 / 目录 / 标签 / 类型 / 时间 / id 集合。
 * 词法路与向量路都要，所以单独抽出来——**别把查询词条件混进来**：
 * 向量召回是"语义相似"的结果，若回查时再要求 `tsquery` 命中，
 * 口语化问句（每个词都必须出现）会把向量结果整片掐死，混合检索退化成"词法重排"。
 */
function filterSql(filters: DocSearchFilters): Prisma.Sql[] {
  const conditions: Prisma.Sql[] = [];
  // 归属过滤（上线前准备方案 §1.3）：个人浏览只搜自己的文档。
  // 共享路（visibility）取代它：谓词进 SQL——"ownerId=我 OR 共享给我"（团队协作 §4.2）。
  if (filters.visibility) {
    conditions.push(docVisibleSql(filters.visibility.userId));
  } else if (filters.ownerId) {
    conditions.push(Prisma.sql`"ownerId" = ${filters.ownerId}`);
  }
  if (typeof filters.inbox === "boolean") {
    conditions.push(Prisma.sql`"inbox" = ${filters.inbox}`);
  }
  if (filters.unfiled) {
    conditions.push(Prisma.sql`"folderId" IS NULL`);
  } else if (filters.folderIds && filters.folderIds.length > 0) {
    conditions.push(Prisma.sql`"folderId" IN (${Prisma.join(filters.folderIds)})`);
  }
  if (filters.docIds && filters.docIds.length > 0) {
    conditions.push(Prisma.sql`"id" IN (${Prisma.join(filters.docIds)})`);
  }
  if (filters.tag) {
    // 与列表页同一条规则：带引号匹配置，避免 `a` 命中 `ab`。
    conditions.push(Prisma.sql`"tags" LIKE ${`%"${filters.tag}"%`}`);
  }
  if (filters.docKind) {
    // 类型过滤（索引页/主题页等）：精确等于，走 (ownerId, docKind) 复合索引。
    conditions.push(Prisma.sql`"docKind" = ${filters.docKind}`);
  }
  if (filters.docKindIn && filters.docKindIn.length > 0) {
    conditions.push(Prisma.sql`"docKind" IN (${Prisma.join(filters.docKindIn)})`);
  }
  if (filters.updatedAfter) {
    conditions.push(Prisma.sql`"updatedAt" >= ${filters.updatedAfter}`);
  }
  return conditions;
}

/** 词法条件：`simple` 配置 + 应用侧切好的空格 token（中文不分词，见文件头）。 */
function lexicalSql(tokens: string): Prisma.Sql {
  return Prisma.sql`to_tsvector('simple'::regconfig, "searchText") @@ plainto_tsquery('simple'::regconfig, ${tokens})`;
}

/** 检索 where 的唯一拼装点：null = 无意义查询或空 id 集合（命中 0 篇）。 */
function searchWhereSql(
  query: string,
  filters: DocSearchFilters,
): { where: Prisma.Sql; tokens: string } | null {
  const tokens = searchTokens(query);
  if (!tokens) return null;
  // 空 id 集合 = 命中 0 篇：不能退化成"不限"，也不能拼出 IN () 坏 SQL。
  if (filters.docIds && filters.docIds.length === 0) return null;

  const where = Prisma.join([lexicalSql(tokens), ...filterSql(filters)], " AND ");
  return { where, tokens };
}

/**
 * 仅筛选、不含查询词——向量召回结果回查用。
 * 向量路自带可见性谓词（`searchChunkVectors` 里 join Document），这里补的是
 * 目录 / 标签 / 类型 / 时间这些**向量路不知道的筛选语义**；没有筛选条件时返回 null（不过滤）。
 */
function filterWhereSql(filters: DocSearchFilters): Prisma.Sql | null {
  if (filters.docIds && filters.docIds.length === 0) return null;
  const conditions = filterSql(filters);
  return conditions.length > 0 ? Prisma.join(conditions, " AND ") : null;
}

/** faceted 计数用的全量命中 id：与 searchDocumentIds 同一 where，不分页、不走向量路。 */
export async function searchAllDocumentIds(
  query: string,
  filters: DocSearchFilters,
): Promise<string[]> {
  const built = searchWhereSql(query, filters);
  if (!built) return [];
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT "id" FROM "Document" WHERE ${built.where}`,
  );
  return rows.map((row) => row.id);
}

export async function searchDocumentIds(
  query: string,
  filters: DocSearchFilters,
  options: DocSearchOptions,
): Promise<DocSearchResult> {
  const built = searchWhereSql(query, filters);
  if (!built) return { ids: [], total: 0 };
  const { where, tokens } = built;
  const order =
    options.sort === "relevance"
      ? Prisma.sql`ts_rank(to_tsvector('simple'::regconfig, "searchText"), plainto_tsquery('simple'::regconfig, ${tokens})) DESC, "updatedAt" DESC`
      : Prisma.sql`"pinned" DESC, "updatedAt" DESC`;

  const [countRows, idRows] = await Promise.all([
    prisma.$queryRaw<Array<{ n: number }>>(
      Prisma.sql`SELECT count(*)::int AS n FROM "Document" WHERE ${where}`,
    ),
    prisma.$queryRaw<Array<{ id: string }>>(
      Prisma.sql`SELECT "id" FROM "Document" WHERE ${where} ORDER BY ${order} LIMIT ${options.take} OFFSET ${options.skip}`,
    ),
  ]);

  const lexicalTotal = countRows[0]?.n ?? 0;
  const pageIds = idRows.map((row) => row.id);

  // 词法-only：recent 排序（浏览动作）或无查询词，不做向量（省一次 embedding 调用）。
  if (options.sort !== "relevance") {
    return { ids: pageIds, total: lexicalTotal };
  }

  // ---- 混合（§4.3）：词法池 + 向量路 RRF 融合 ----
  const poolRows = await prisma.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT "id" FROM "Document" WHERE ${where} ORDER BY ${order} LIMIT ${FUSION_POOL}`,
  );
  const lexicalPool = poolRows.map((row) => row.id);

  let vectorDocIds: string[] = [];
  let vectorHits = new Map<string, ChunkHit[]>();
  try {
    const ranked = await vectorDocRanking(
      query,
      // 个人浏览路：teamIds 空 → 谓词退化为纯 ownerId（与旧语义一致）。
      filters.visibility ?? { userId: filters.ownerId ?? "", teamIds: [] },
    );
    vectorDocIds = ranked.docIds;
    vectorHits = ranked.hits;
  } catch (e) {
    logEvent("context.vector_fallback", {
      stage: "search",
      reason: (e as Error).message.slice(0, 160),
    });
  }

  // 向量路只按可见性 + 非草稿过滤；folder/tag/docKind/updatedAfter 这些
  // 筛选条件必须在这里再收口一次——否则融合会把不符合筛选条件的文档
  // 拉回结果（例如 scope=topic 却混进普通文档，或 updatedAfter 之后明明
  // 没有更新却返回了旧文档）。向量候选 ≤ VECTOR_K，按 id 回查一次足够便宜。
  //
  // **这里刻意不再带查询词条件**：向量召回本就与字面词无关，若回查时要求
  // `tsquery` 命中，口语化问句会把向量结果整片过滤掉，混合检索等于白做
  // （2026-12-24 由 `pnpm eval:retrieval` 实测发现：修复前 19/19 条自然语言
  //  查询全为空结果）。
  const filterWhere = filterWhereSql(filters);
  if (vectorDocIds.length > 0 && filterWhere) {
    const allowedRows = await prisma.$queryRaw<Array<{ id: string }>>(
      Prisma.sql`SELECT "id" FROM "Document" WHERE ${filterWhere} AND "id" IN (${Prisma.join(vectorDocIds)})`,
    );
    const allowed = new Set(allowedRows.map((row) => row.id));
    vectorDocIds = vectorDocIds.filter((id) => allowed.has(id));
  }

  // 向量路没结果（未配置 / 失败 / 空库）→ 保持纯词法序，前端零感知。
  if (vectorDocIds.length === 0) {
    return { ids: pageIds, total: lexicalTotal };
  }

  const fused = fuseRanks(lexicalPool, vectorDocIds);
  const fusedIds = fused.map((entry) => entry.id);
  const fusedPage = fusedIds.slice(options.skip, options.skip + options.take);
  // 页面兜底：融合池翻尽后（skip 超出池子）退回词法页序。
  const ids = fusedPage.length > 0 ? fusedPage : pageIds;

  /** 只带当前页文档的命中片段，按相似度降序、每篇截 2 段。 */
  const chunks: Record<string, ChunkHit[]> = {};
  for (const id of ids) {
    const list = vectorHits.get(id);
    if (list) chunks[id] = [...list].sort((a, b) => b.score - a.score).slice(0, CHUNKS_PER_DOC);
  }

  // total 以词法计数为基线：分页器要的是"大致规模"，融合序只影响前几页的排序。
  // 但向量路会把字面不命中的文档带回首页（这本就是混合检索的价值），此时纯词法计数
  // 会是 0——列表页会出现"共 0 条却有内容"。所以至少取融合池大小：那是**至少**语义
  // （池上限 FUSION_POOL），不是精确总数；与 §7.2-17"上限要诚实标注"同一思路。
  const total = Math.max(lexicalTotal, fusedIds.length);
  return { ids, total, chunks };
}
