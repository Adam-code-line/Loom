/**
 * Wiki 主导航写路径（docs/04-知识区与Wiki/Wiki统一索引树方案.md §9.1）。
 *
 * 所有导航变更集中在这里：校验 owner / 类型 / 单父 / 环，再在事务内落库。
 * 不更新文档正文、`blocks / searchText / semanticsHash`，也不制造文档版本；
 * 同级排序只写 `position`，不触碰 `Document.updatedAt`。
 *
 * 页面与 API 不得直接 upsert `WikiIndexNode`，必须调用这里的函数。
 */

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { isTopicDoc } from "@/lib/documents/taxonomy";
import {
  validateWikiNodeMove,
  type WikiMoveRejection,
  type WikiNavigationRow,
  type WikiNodeDocument,
} from "@/lib/wiki/index-tree";
import {
  WIKI_NODE_DOC_SELECT,
  toWikiNodeDocument,
} from "@/lib/wiki/load-index-tree";

export type WikiNavigationResult =
  | { ok: true; changed: boolean }
  | { ok: false; reason: WikiMoveRejection };

export interface PlaceWikiNodeInput {
  ownerId: string;
  documentId: string;
  /** null = 根索引 / 未归入索引。 */
  parentId: string | null;
  /** 省略时：已在同一父节点下保持原位置，否则追加到同级末尾。 */
  position?: number;
}

async function loadContext(
  tx: Prisma.TransactionClient,
  ownerId: string,
  documentIds: readonly string[],
): Promise<{ rows: WikiNavigationRow[]; documents: WikiNodeDocument[] }> {
  const rows = await tx.wikiIndexNode.findMany({
    where: { ownerId },
    select: { documentId: true, parentId: true, position: true },
  });
  const ids = [...new Set([...rows.map((row) => row.documentId), ...documentIds])].filter(
    Boolean,
  );
  const docRows =
    ids.length > 0
      ? await tx.document.findMany({
          where: { ownerId, id: { in: ids } },
          select: WIKI_NODE_DOC_SELECT,
        })
      : [];
  return { rows, documents: docRows.map(toWikiNodeDocument) };
}

async function nextPosition(
  tx: Prisma.TransactionClient,
  ownerId: string,
  parentId: string | null,
): Promise<number> {
  const aggregate = await tx.wikiIndexNode.aggregate({
    where: { ownerId, parentId },
    _max: { position: true },
  });
  return (aggregate._max.position ?? -1) + 1;
}

/**
 * 放置或移动一个索引 / 主题节点（一个文档只有一个导航位置）。
 *
 * 主题传 `parentId = null` 等价于「移出索引」：删除关系行，读模型归入
 * `unplacedTopics`；索引传 null 则是根索引。
 */
export async function placeWikiNode(
  input: PlaceWikiNodeInput,
): Promise<WikiNavigationResult> {
  return prisma.$transaction(async (tx) => {
    const { rows, documents } = await loadContext(tx, input.ownerId, [
      input.documentId,
      ...(input.parentId ? [input.parentId] : []),
    ]);

    const validation = validateWikiNodeMove({
      rows,
      documents,
      documentId: input.documentId,
      parentId: input.parentId,
    });
    if (!validation.ok) return validation;

    const existing = rows.find((row) => row.documentId === input.documentId);
    const doc = documents.find((item) => item.id === input.documentId);

    if (input.parentId === null && doc && isTopicDoc(doc)) {
      const deleted = await tx.wikiIndexNode.deleteMany({
        where: { ownerId: input.ownerId, documentId: input.documentId },
      });
      return { ok: true, changed: deleted.count > 0 };
    }

    const position =
      input.position ??
      (existing && existing.parentId === input.parentId
        ? existing.position
        : await nextPosition(tx, input.ownerId, input.parentId));

    const changed =
      !existing ||
      existing.parentId !== input.parentId ||
      existing.position !== position;

    if (changed) {
      await tx.wikiIndexNode.upsert({
        where: { documentId: input.documentId },
        create: {
          documentId: input.documentId,
          ownerId: input.ownerId,
          parentId: input.parentId,
          position,
        },
        update: { parentId: input.parentId, position },
      });
    }
    return { ok: true, changed };
  });
}

/** 移出索引 / 取消导航位置。索引节点下次读模型自动成为根。 */
export async function removeWikiNode(input: {
  ownerId: string;
  documentId: string;
}): Promise<WikiNavigationResult> {
  const deleted = await prisma.wikiIndexNode.deleteMany({
    where: { ownerId: input.ownerId, documentId: input.documentId },
  });
  return { ok: true, changed: deleted.count > 0 };
}

export type WikiReorderRejection = "siblings-mismatch";

export type WikiReorderResult =
  | { ok: true; changed: boolean }
  | { ok: false; reason: WikiReorderRejection };

/**
 * 同级排序：`orderedIds` 必须是该父节点下全部子节点的完整排列。
 *
 * 只写 `position`（0..n-1）；不改变父子关系，也不更新文档时间。
 */
export async function reorderWikiSiblings(input: {
  ownerId: string;
  parentId: string | null;
  orderedIds: readonly string[];
}): Promise<WikiReorderResult> {
  return prisma.$transaction(async (tx) => {
    const siblings = await tx.wikiIndexNode.findMany({
      where: { ownerId: input.ownerId, parentId: input.parentId },
      select: { documentId: true, position: true },
    });
    const siblingIds = new Set(siblings.map((row) => row.documentId));
    const ordered = [...new Set(input.orderedIds)];
    if (
      ordered.length !== siblingIds.size ||
      ordered.some((id) => !siblingIds.has(id))
    ) {
      return { ok: false, reason: "siblings-mismatch" };
    }

    let changed = false;
    for (let index = 0; index < ordered.length; index += 1) {
      const current = siblings.find((row) => row.documentId === ordered[index]);
      if (current && current.position === index) continue;
      await tx.wikiIndexNode.updateMany({
        where: { ownerId: input.ownerId, documentId: ordered[index] },
        data: { position: index },
      });
      changed = true;
    }
    return { ok: true, changed };
  });
}
