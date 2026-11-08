import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { uniqueTokens } from "@/lib/search/tokenize";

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
  /** 归属过滤：传了就只搜这个用户的文档（上线前准备方案 §1.3）。 */
  ownerId?: string;
  inbox?: boolean;
  /** 已展开成"自己 + 子目录"的 id 列表；空数组表示不限。 */
  folderIds?: string[];
  tag?: string;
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
}

/** 无意义的查询（全是单字/标点）直接返回空，不发 SQL。 */
export function searchTokens(query: string): string {
  return uniqueTokens(query).join(" ");
}

export async function searchDocumentIds(
  query: string,
  filters: DocSearchFilters,
  options: DocSearchOptions,
): Promise<DocSearchResult> {
  const tokens = searchTokens(query);
  if (!tokens) return { ids: [], total: 0 };

  const conditions: Prisma.Sql[] = [
    Prisma.sql`to_tsvector('simple'::regconfig, "searchText") @@ plainto_tsquery('simple'::regconfig, ${tokens})`,
  ];
  // 归属过滤（上线前准备方案 §1.3）：检索永远只在当前用户的文档里搜。
  if (filters.ownerId) {
    conditions.push(Prisma.sql`"ownerId" = ${filters.ownerId}`);
  }
  if (typeof filters.inbox === "boolean") {
    conditions.push(Prisma.sql`"inbox" = ${filters.inbox}`);
  }
  if (filters.folderIds && filters.folderIds.length > 0) {
    conditions.push(Prisma.sql`"folderId" IN (${Prisma.join(filters.folderIds)})`);
  }
  if (filters.tag) {
    // 与列表页同一条规则：带引号匹配置，避免 `a` 命中 `ab`。
    conditions.push(Prisma.sql`"tags" LIKE ${`%"${filters.tag}"%`}`);
  }

  const where = Prisma.join(conditions, " AND ");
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

  return { ids: idRows.map((row) => row.id), total: countRows[0]?.n ?? 0 };
}
