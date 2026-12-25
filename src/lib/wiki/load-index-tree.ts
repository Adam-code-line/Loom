/**
 * Wiki 统一索引树读模型（docs/04-知识区与Wiki/Wiki统一索引树方案.md §7.3）。
 *
 * 一次取数、无 N+1：
 *   - 导航关系行全量取（导航完整性数据，不做固定 take）；
 *   - 索引 / 主题文档 + 关系行指向的脏数据文档一起取，交给纯函数集中降级；
 *   - 主题来源只取 `sourceDocIds` 声明且对 viewer 可见的正式文档，
 *     共享来源复用 `loadExternalSourceDocs`，不绕过 `access.ts`。
 *
 * 页面与组件不得自己查 `WikiIndexNode`，统一从这里拿树。
 */

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { parseStringArray } from "@/lib/db-mappers";
import { COMPILED_DOC_KINDS, isFormalDoc, isTopicDoc, mergedDocWhere } from "@/lib/documents/taxonomy";
import {
  buildWikiIndexTree,
  type WikiNavigationTree,
  type WikiNodeDocument,
  type WikiSourceDocument,
} from "@/lib/wiki/index-tree";
import { loadExternalSourceDocs } from "@/lib/wiki/sources";

/** 导航写路径与读模型共用的文档字段（避免两处各写一份 select）。 */
export const WIKI_NODE_DOC_SELECT = {
  id: true,
  title: true,
  docKind: true,
  inbox: true,
  pinned: true,
  updatedAt: true,
  summary: true,
  sourceDocIds: true,
  ownerId: true,
} as const;

export type WikiNodeDocRow = Prisma.DocumentGetPayload<{
  select: typeof WIKI_NODE_DOC_SELECT;
}>;

/** Prisma 行 → 纯函数输入（日期转毫秒、JSON 列解析成数组）。 */
export function toWikiNodeDocument(row: WikiNodeDocRow): WikiNodeDocument {
  return {
    id: row.id,
    title: row.title,
    docKind: row.docKind,
    inbox: row.inbox,
    pinned: row.pinned,
    updatedAt: row.updatedAt.getTime(),
    summary: row.summary,
    sourceDocIds: parseStringArray(row.sourceDocIds),
    ownerId: row.ownerId,
  };
}

export interface LoadWikiIndexTreeOptions {
  currentDocId?: string;
  /** 共享来源的可见性主体；默认等于 ownerId（本人 Wiki）。 */
  viewerId?: string;
}

/**
 * 加载某个 owner 的统一索引树。
 *
 * 读者页只需要同一入口传 `currentDocId`：树算法与 Wiki 首页完全一致，
 * 差异只在调用方需要哪些附加数据（本函数只加载树必需的数据）。
 */
export async function loadWikiIndexTree(
  ownerId: string,
  options: LoadWikiIndexTreeOptions = {},
): Promise<WikiNavigationTree> {
  const rows = await prisma.wikiIndexNode.findMany({
    where: { ownerId },
    select: {
      documentId: true,
      parentId: true,
      position: true,
      // 结构工作台要区分「自动归位」和「用户锁定」，读模型一次带出，避免页面另查关系行。
      managedBy: true,
      locked: true,
    },
  });

  const nodeIds = rows.map((row) => row.documentId);
  const nodeRows = await prisma.document.findMany({
    where: {
      ownerId,
      // 被并页（重定向）即使残留节点也不进导航（合并方案 §4.5.8）。
      ...mergedDocWhere(),
      ...(nodeIds.length > 0
        ? {
            OR: [
              { docKind: { in: [...COMPILED_DOC_KINDS] } },
              { id: { in: nodeIds } },
            ],
          }
        : { docKind: { in: [...COMPILED_DOC_KINDS] } }),
    },
    select: WIKI_NODE_DOC_SELECT,
  });

  const documents = nodeRows.map(toWikiNodeDocument);

  // 只取正式主题声明的来源；草稿主题不进入可见树，也不加载其来源。
  const declaredSourceIds = new Set<string>();
  for (const doc of documents) {
    if (doc.inbox || !isTopicDoc(doc)) continue;
    for (const id of doc.sourceDocIds ?? []) {
      if (id && id !== doc.id) declaredSourceIds.add(id);
    }
  }

  const knownIds = new Set(documents.map((doc) => doc.id));
  const missing = [...declaredSourceIds].filter((id) => !knownIds.has(id));

  const ownSourceRows =
    missing.length > 0
      ? await prisma.document.findMany({
          where: { ownerId, id: { in: missing } },
          select: {
            id: true,
            title: true,
            docKind: true,
            inbox: true,
            tags: true,
            updatedAt: true,
          },
        })
      : [];
  const formalOwnSources = ownSourceRows.filter(isFormalDoc);

  const knownForExternal = new Set([
    ...knownIds,
    ...ownSourceRows.map((row) => row.id),
  ]);
  const externalSources =
    missing.length > 0
      ? await loadExternalSourceDocs(
          options.viewerId ?? ownerId,
          missing,
          knownForExternal,
        )
      : [];

  const sourceDocs: WikiSourceDocument[] = [
    ...formalOwnSources.map((row) => ({
      id: row.id,
      title: row.title,
      updatedAt: row.updatedAt.getTime(),
    })),
    ...externalSources.map((row) => ({
      id: row.id,
      title: row.title,
      updatedAt: row.updatedAt.getTime(),
    })),
  ];

  return buildWikiIndexTree({
    rows,
    documents,
    sourceDocs,
    currentDocId: options.currentDocId,
  });
}
