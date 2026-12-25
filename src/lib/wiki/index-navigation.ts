/**
 * Wiki 主导航写路径（docs/04-知识区与Wiki/Wiki统一索引树方案.md §9.1、
 * docs/04-知识区与Wiki/索引树可视化维护与自动归位方案.md §六）。
 *
 * 所有导航变更集中在这里：校验 owner / 类型 / 单父 / 环，再在事务内落库。
 * 不更新文档正文、`blocks / searchText / semanticsHash`，也不制造文档版本；
 * 同级排序只写 `position`，不触碰 `Document.updatedAt`。
 *
 * 三种写入来源共用同一条路径（managedBy 记录最后决定者）：
 *   - `manual` / `agent_proposal`：用户操作或已签收提案，受锁定保护但可覆盖自动；
 *   - `auto`：确定性自动归位，只处理未放置主题，不创建索引、不搬已放置节点；
 *   - `backfill`：首次回填，只补空缺。
 *
 * 页面与 API 不得直接 upsert `WikiIndexNode`，必须调用这里的函数。
 */

import { randomUUID } from "node:crypto";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { cleanupAttachmentFiles } from "@/lib/documents/delete";
import { docWriteData } from "@/lib/db-mappers";
import { createDoc } from "@/lib/documents/types";
import { INDEX_DOC_KIND, isIndexDoc, isTopicDoc, mergedDocWhere, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { logEvent } from "@/lib/observability";
import {
  INDEX_PAGE_TITLE,
  validateWikiNodeMove,
  type WikiMoveRejection,
  type WikiNavigationRow,
  type WikiNodeDocument,
} from "@/lib/wiki/index-tree";
import {
  WIKI_NODE_DOC_SELECT,
  toWikiNodeDocument,
} from "@/lib/wiki/load-index-tree";
import { planWikiAutoPlacement } from "@/lib/wiki/index-auto-place";
import { documentTopicTags, resolveRootFolders } from "@/lib/wiki/topics";
import type { WikiIndexAction, WikiNavSource } from "@/lib/wiki/updates-pure";

/** 导航写入来源：唯一来源在 updates-pure（与更新流映射共用）。 */
export type WikiNavigationSource = WikiNavSource;

/** 位置最后决定者：自动任务只跳过 `manual`；`locked` 优先于一切自动写入。 */
const MANAGED_BY: Record<WikiNavigationSource, "manual" | "auto" | "backfill"> = {
  manual: "manual",
  agent_proposal: "manual",
  auto: "auto",
  backfill: "backfill",
};

/** 导航动作：唯一来源在 updates-pure（与更新流映射共用）。 */
export type WikiNavigationAction = WikiIndexAction;

type NavigationRow = WikiNavigationRow & {
  managedBy: string;
  locked: boolean;
};

export type WikiNavigationResult =
  | { ok: true; changed: boolean; batchId: string }
  | { ok: false; reason: WikiMoveRejection | "locked" | "stale" };

export interface PlaceWikiNodeInput {
  ownerId: string;
  documentId: string;
  /** null = 根索引 / 未归入索引。 */
  parentId: string | null;
  /** 省略时：已在同一父节点下保持原位置，否则追加到同级末尾。 */
  position?: number;
  source?: WikiNavigationSource;
  actorId?: string | null;
  /** 同一批操作共用；省略则新开一批（撤销按批次）。 */
  batchId?: string;
  /** 并发基线：与当前关系行不一致时返回 stale，客户端刷新后重试。 */
  base?: { parentId: string | null; position: number };
}

async function loadContext(
  tx: Prisma.TransactionClient,
  ownerId: string,
  documentIds: readonly string[],
): Promise<{ rows: NavigationRow[]; documents: WikiNodeDocument[] }> {
  const rows = await tx.wikiIndexNode.findMany({
    where: { ownerId },
    select: {
      documentId: true,
      parentId: true,
      position: true,
      managedBy: true,
      locked: true,
    },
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
 * 写一条审计。只记结构变化，不复制文档内容；
 * `beforePosition = null` 表示此前没有导航行（新建 / 从未放置）。
 */
function audit(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    batchId: string;
    documentId: string;
    action: WikiNavigationAction;
    before: { parentId: string | null; position: number } | null;
    after: { parentId: string | null; position: number } | null;
    source: WikiNavigationSource;
    actorId?: string | null;
  },
): Promise<unknown> {
  return tx.wikiIndexChange.create({
    data: {
      ownerId: input.ownerId,
      batchId: input.batchId,
      documentId: input.documentId,
      action: input.action,
      beforeParentId: input.before?.parentId ?? null,
      beforePosition: input.before?.position ?? null,
      afterParentId: input.after?.parentId ?? null,
      afterPosition: input.after?.position ?? null,
      source: input.source,
      actorId: input.actorId ?? null,
    },
  });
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
    const source = input.source ?? "manual";
    const batchId = input.batchId ?? randomUUID();

    if (
      input.base &&
      ((existing?.parentId ?? null) !== input.base.parentId ||
        (existing?.position ?? null) !== input.base.position)
    ) {
      return { ok: false, reason: "stale" };
    }
    if (existing?.locked && (source === "auto" || source === "agent_proposal")) {
      return { ok: false, reason: "locked" };
    }

    if (input.parentId === null && doc && isTopicDoc(doc)) {
      const deleted = await tx.wikiIndexNode.deleteMany({
        where: { ownerId: input.ownerId, documentId: input.documentId },
      });
      if (deleted.count > 0 && existing) {
        await audit(tx, {
          ownerId: input.ownerId,
          batchId,
          documentId: input.documentId,
          action: "remove",
          before: { parentId: existing.parentId, position: existing.position },
          after: null,
          source,
          actorId: input.actorId,
        });
      }
      return { ok: true, changed: deleted.count > 0, batchId };
    }

    const position =
      input.position ??
      (existing && existing.parentId === input.parentId
        ? existing.position
        : await nextPosition(tx, input.ownerId, input.parentId));

    const changed =
      !existing ||
      existing.parentId !== input.parentId ||
      existing.position !== position ||
      existing.managedBy !== MANAGED_BY[source];

    if (changed) {
      await tx.wikiIndexNode.upsert({
        where: { documentId: input.documentId },
        create: {
          documentId: input.documentId,
          ownerId: input.ownerId,
          parentId: input.parentId,
          position,
          managedBy: MANAGED_BY[source],
        },
        update: {
          parentId: input.parentId,
          position,
          managedBy: MANAGED_BY[source],
        },
      });
      await audit(tx, {
        ownerId: input.ownerId,
        batchId,
        documentId: input.documentId,
        action: existing ? "move" : "place",
        before: existing
          ? { parentId: existing.parentId, position: existing.position }
          : null,
        after: { parentId: input.parentId, position },
        source,
        actorId: input.actorId,
      });
    }
    return { ok: true, changed, batchId };
  });
}

/**
 * 索引节点是否被人工锁定（合并前的检查）。
 *
 * 锁定 = 人明确固定了这页的结构位置；被并页的节点要被删除，必须先解锁。
 * 读关系行只能在这里（导航写路径），合并服务不直接碰 `wikiIndexNode`。
 */
export async function isWikiNodeLocked(documentId: string): Promise<boolean> {
  const node = await prisma.wikiIndexNode.findUnique({
    where: { documentId },
    select: { locked: true },
  });
  return Boolean(node?.locked);
}

/**
 * 事务内删除一篇主题页的导航节点并记审计（合并使用）。
 *
 * 放在导航写路径而不是合并服务里：`WikiIndexNode` 的唯一访问面就是本文件
 * （守卫 `verify/wiki-index-tree-guard.test.ts`），合并只表达"要移除"。
 */
export async function removeTopicNodeInTx(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    documentId: string;
    batchId: string;
    actorId?: string | null;
  },
): Promise<boolean> {
  const node = await tx.wikiIndexNode.findUnique({
    where: { documentId: input.documentId },
    select: { parentId: true, position: true },
  });
  if (!node) return false;
  await tx.wikiIndexNode.delete({ where: { documentId: input.documentId } });
  await audit(tx, {
    ownerId: input.ownerId,
    batchId: input.batchId,
    documentId: input.documentId,
    action: "remove",
    before: { parentId: node.parentId, position: node.position },
    after: null,
    source: "manual",
    actorId: input.actorId,
  });
  return true;
}

/** 移出索引 / 取消导航位置。索引节点下次读模型自动成为根。 */
export async function removeWikiNode(input: {  ownerId: string;
  documentId: string;
  source?: WikiNavigationSource;
  actorId?: string | null;
  batchId?: string;
}): Promise<WikiNavigationResult> {
  return placeWikiNode({
    ownerId: input.ownerId,
    documentId: input.documentId,
    parentId: null,
    source: input.source,
    actorId: input.actorId,
    batchId: input.batchId,
  });
}

export type WikiReorderRejection = "siblings-mismatch";

export type WikiReorderResult =
  | { ok: true; changed: boolean; batchId: string }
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
  source?: WikiNavigationSource;
  actorId?: string | null;
  batchId?: string;
}): Promise<WikiReorderResult> {
  return prisma.$transaction(async (tx) => {
    const siblings = await tx.wikiIndexNode.findMany({
      where: { ownerId: input.ownerId, parentId: input.parentId },
      select: { documentId: true, position: true, locked: true },
    });
    const siblingIds = new Set(siblings.map((row) => row.documentId));
    const ordered = [...new Set(input.orderedIds)];
    if (
      ordered.length !== siblingIds.size ||
      ordered.some((id) => !siblingIds.has(id))
    ) {
      return { ok: false, reason: "siblings-mismatch" };
    }

    const source = input.source ?? "manual";
    const batchId = input.batchId ?? randomUUID();
    let changed = false;
    for (let index = 0; index < ordered.length; index += 1) {
      const current = siblings.find((row) => row.documentId === ordered[index]);
      if (!current || current.position === index) continue;
      if (
        current.locked &&
        (source === "auto" || source === "agent_proposal")
      ) {
        continue;
      }
      await tx.wikiIndexNode.updateMany({
        where: { ownerId: input.ownerId, documentId: ordered[index] },
        data: { position: index, managedBy: MANAGED_BY[source] },
      });
      await audit(tx, {
        ownerId: input.ownerId,
        batchId,
        documentId: ordered[index],
        action: "reorder",
        before: { parentId: input.parentId, position: current.position },
        after: { parentId: input.parentId, position: index },
        source,
        actorId: input.actorId,
      });
      changed = true;
    }
    return { ok: true, changed, batchId };
  });
}

export type WikiLockResult =
  | { ok: true; changed: boolean; batchId?: string }
  | { ok: false; reason: "node-missing" };

/**
 * 锁定 / 解锁一个导航位置。
 *
 * 锁定只影响自动归位与 Agent 提案；用户手动移动仍然允许（锁定的是"位置"，
 * 不是"禁止本人整理"）。锁定状态变化同样写审计。
 */
export async function setWikiNodeLocked(input: {
  ownerId: string;
  documentId: string;
  locked: boolean;
  actorId?: string | null;
}): Promise<WikiLockResult> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.wikiIndexNode.findFirst({
      where: { ownerId: input.ownerId, documentId: input.documentId },
      select: { parentId: true, position: true, locked: true },
    });
    if (!row) return { ok: false, reason: "node-missing" };
    if (row.locked === input.locked) return { ok: true, changed: false };
    // 返回 batchId：工作台的「撤销上一批」必须指向这次锁定，而不是上一条历史。
    const batchId = randomUUID();
    await tx.wikiIndexNode.updateMany({
      where: { ownerId: input.ownerId, documentId: input.documentId },
      data: { locked: input.locked },
    });
    await audit(tx, {
      ownerId: input.ownerId,
      batchId,
      documentId: input.documentId,
      action: input.locked ? "lock" : "unlock",
      before: { parentId: row.parentId, position: row.position },
      after: { parentId: row.parentId, position: row.position },
      source: "manual",
      actorId: input.actorId,
    });
    return { ok: true, changed: true, batchId };
  });
}

/* ------------------------------ 索引创建 ------------------------------ */

export type CreateWikiIndexResult =
  | { ok: true; documentId: string; position: number; batchId: string }
  | { ok: false; reason: "title-empty" | "snapshot-title" | WikiMoveRejection };

/**
 * 新建一个索引页（`docKind=index`）并挂到指定父索引 / 根。
 *
 * 只允许用户操作、首次回填或已签收提案调用；自动归位永远不建索引。
 * 正文保持空串：索引页的目录由统一树单独渲染，不在这里抄一份。
 */
export async function createWikiIndex(input: {
  ownerId: string;
  title: string;
  parentId?: string | null;
  content?: string;
  source?: WikiNavigationSource;
  actorId?: string | null;
  batchId?: string;
}): Promise<CreateWikiIndexResult> {
  return prisma.$transaction((tx) => createWikiIndexInTx(tx, input));
}

/**
 * 同一事务内的索引创建（回填批量落库复用，避免第二份「建索引文档」实现）。
 * 调用方负责提交事务与错误处理。
 */
export async function createWikiIndexInTx(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    title: string;
    parentId?: string | null;
    content?: string;
    source?: WikiNavigationSource;
    actorId?: string | null;
    batchId?: string;
    /** 首次回填的幂等键；日常创建为 null。 */
    originKey?: string | null;
    /** 调用方已算好的位置（回填计划）；省略则追加到同级末尾。 */
    position?: number;
  },
): Promise<CreateWikiIndexResult> {
  const title = input.title.trim();
  if (!title) return { ok: false, reason: "title-empty" };
  if (title === INDEX_PAGE_TITLE) return { ok: false, reason: "snapshot-title" };
  const parentId = input.parentId ?? null;
  const source = input.source ?? "manual";

  const { rows, documents } = await loadContext(tx, input.ownerId, parentId ? [parentId] : []);
  // 用一个临时 id 复用同一套移动校验（类型 / 草稿 / 跨 owner / 环）。
  const provisionalId = `pending:${randomUUID()}`;
  const provisional: WikiNodeDocument = {
    id: provisionalId,
    title,
    docKind: INDEX_DOC_KIND,
    inbox: false,
    updatedAt: Date.now(),
    ownerId: input.ownerId,
  };
  const validation = validateWikiNodeMove({
    rows,
    documents: [...documents, provisional],
    documentId: provisionalId,
    parentId,
  });
  if (!validation.ok) return validation;

  const batchId = input.batchId ?? randomUUID();
  const position =
    input.position ?? (await nextPosition(tx, input.ownerId, parentId));
  const doc = createDoc({
    title,
    content: input.content ?? "",
    inbox: false,
  });
  const created = await tx.document.create({
    data: {
      ...docWriteData(doc),
      ownerId: input.ownerId,
      docKind: INDEX_DOC_KIND,
    },
    select: { id: true },
  });
  await tx.wikiIndexNode.create({
    data: {
      documentId: created.id,
      ownerId: input.ownerId,
      parentId,
      position,
      originKey: input.originKey ?? null,
      managedBy: MANAGED_BY[source],
    },
  });
  await audit(tx, {
    ownerId: input.ownerId,
    batchId,
    documentId: created.id,
    action: "create-index",
    before: null,
    after: { parentId, position },
    source,
    actorId: input.actorId,
  });
  return { ok: true, documentId: created.id, position, batchId };
}

/* ------------------------------ 批量放置 ------------------------------ */

export interface WikiNavigationPlacement {
  documentId: string;
  parentId: string | null;
  position?: number;
}

export interface ApplyNavigationPlanResult {
  batchId: string;
  placed: string[];
  skipped: Array<{ documentId: string; reason: WikiMoveRejection | "locked" }>;
}

/**
 * 批量放置（自动归位 / 回填 / 已签收提案共用）。
 *
 * 一个事务内加载一次关系行与文档，逐个复用 `validateWikiNodeMove`；
 * 已放置且位置未变的节点不写库、不产生审计噪音。
 */
export async function applyNavigationPlan(input: {
  ownerId: string;
  placements: readonly WikiNavigationPlacement[];
  source: WikiNavigationSource;
  actorId?: string | null;
  batchId?: string;
}): Promise<ApplyNavigationPlanResult> {
  return prisma.$transaction((tx) => applyNavigationPlanInTx(tx, input));
}

/**
 * 同一事务内的批量放置。
 *
 * 签收「索引结构调整」提案要在**一个事务**里完成认领提案、建索引与应用移动，
 * 因此把循环体抽成可复用实现；外部入口 `applyNavigationPlan` 只是包一层事务，
 * 行为与审计口径完全不变。
 */
export async function applyNavigationPlanInTx(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    placements: readonly WikiNavigationPlacement[];
    source: WikiNavigationSource;
    actorId?: string | null;
    batchId?: string;
  },
): Promise<ApplyNavigationPlanResult> {
  const batchId = input.batchId ?? randomUUID();
  const { rows, documents } = await loadContext(
    tx,
    input.ownerId,
    input.placements.flatMap((item) => [
      item.documentId,
      ...(item.parentId ? [item.parentId] : []),
    ]),
  );
  const rowByDoc = new Map(rows.map((row) => [row.documentId, row]));
  const maxPosition = new Map<string | null, number>();
  for (const row of rows) {
    maxPosition.set(
      row.parentId,
      Math.max(maxPosition.get(row.parentId) ?? -1, row.position),
    );
  }
  const cursorFor = (parentId: string | null): number => {
    const next = (maxPosition.get(parentId) ?? -1) + 1;
    maxPosition.set(parentId, next);
    return next;
  };

  const placed: string[] = [];
  const skipped: ApplyNavigationPlanResult["skipped"] = [];

  for (const placement of input.placements) {
    const validation = validateWikiNodeMove({
      rows,
      documents,
      documentId: placement.documentId,
      parentId: placement.parentId,
    });
    if (!validation.ok) {
      skipped.push({ documentId: placement.documentId, reason: validation.reason });
      continue;
    }
    const existing = rowByDoc.get(placement.documentId);
    if (
      existing?.locked &&
      (input.source === "auto" || input.source === "agent_proposal")
    ) {
      skipped.push({ documentId: placement.documentId, reason: "locked" });
      continue;
    }
    const position = placement.position ?? cursorFor(placement.parentId);
    const changed =
      !existing ||
      existing.parentId !== placement.parentId ||
      existing.position !== position ||
      existing.managedBy !== MANAGED_BY[input.source];
    if (!changed) continue;

    await tx.wikiIndexNode.upsert({
      where: { documentId: placement.documentId },
      create: {
        documentId: placement.documentId,
        ownerId: input.ownerId,
        parentId: placement.parentId,
        position,
        managedBy: MANAGED_BY[input.source],
      },
      update: {
        parentId: placement.parentId,
        position,
        managedBy: MANAGED_BY[input.source],
      },
    });
    await audit(tx, {
      ownerId: input.ownerId,
      batchId,
      documentId: placement.documentId,
      action: existing ? "move" : "place",
      before: existing
        ? { parentId: existing.parentId, position: existing.position }
        : null,
      after: { parentId: placement.parentId, position },
      source: input.source,
      actorId: input.actorId,
    });
    placed.push(placement.documentId);
  }

  return { batchId, placed, skipped };
}

/* ------------------------------ 自动归位 ------------------------------ */

export interface AutoPlaceOutcome {
  batchId?: string;
  placed: number;
  skipped: Array<{ documentId: string; reason: string }>;
}

/**
 * 把未放置的正式主题归入**已有**索引（确定性规则，不调模型）。
 *
 * 触发点：主题提案签收、主题草稿转正、（可选的）全库整理。
 * 没有匹配索引时留在未归入，绝不自动新建索引；已在树中的主题不移动。
 * best-effort：失败只记事件，不阻塞主题页写入。
 */
export async function autoPlaceUnplacedTopics(input: {
  ownerId: string;
  /** 限定单篇 / 单批主题；省略 = 全部未放置主题。 */
  documentIds?: readonly string[];
  actorId?: string | null;
}): Promise<AutoPlaceOutcome> {
  try {
    const [rows, topicRows, indexRows, folderRows] = await Promise.all([
      prisma.wikiIndexNode.findMany({
        where: { ownerId: input.ownerId },
        // originKey 在关系行上（`folder:<id>` / `tag:<name>`），不在 Document 上；
        // 早前这里从 Document select 它，导致整条自动归位静默失败（只留 wiki.structure.auto error）。
        select: { documentId: true, parentId: true, position: true, originKey: true },
      }),
      prisma.document.findMany({
        where: {
          ownerId: input.ownerId,
          docKind: TOPIC_DOC_KIND,
          inbox: false,
          // 被并页不进导航（合并时已删其索引节点，这里再兜一层）。
          ...mergedDocWhere(),
          ...(input.documentIds ? { id: { in: [...input.documentIds] } } : {}),
        },
        select: { id: true, title: true, folderId: true, tags: true },
      }),
      prisma.document.findMany({
        where: { ownerId: input.ownerId, docKind: INDEX_DOC_KIND, inbox: false },
        select: { id: true, title: true },
      }),
      prisma.folder.findMany({
        where: { ownerId: input.ownerId },
        select: { id: true, name: true, parentId: true },
      }),
    ]);
    if (topicRows.length === 0) return { placed: 0, skipped: [] };

    const roots = resolveRootFolders(folderRows);
    const originKeyById = new Map(rows.map((row) => [row.documentId, row.originKey ?? null]));
    const plan = planWikiAutoPlacement({
      topics: topicRows.map((topic) => {
        const root = topic.folderId ? roots.get(topic.folderId) : undefined;
        return {
          documentId: topic.id,
          folderName: root?.name ?? null,
          folderKey: root ? `folder:${root.id}` : null,
          tags: documentTopicTags(topic),
        };
      }),
      indexes: indexRows.map((index) => ({
        documentId: index.id,
        title: index.title,
        originKey: originKeyById.get(index.id) ?? null,
      })),
      rows,
    });

    const skipped = plan.skipped.map((item) => ({
      documentId: item.documentId,
      reason: item.reason,
    }));
    if (plan.placements.length === 0) {
      logEvent("wiki.structure.auto", {
        owner: input.ownerId.slice(0, 8),
        placed: 0,
        skipped: skipped.length,
      });
      return { placed: 0, skipped };
    }

    const result = await applyNavigationPlan({
      ownerId: input.ownerId,
      placements: plan.placements,
      source: "auto",
      actorId: input.actorId,
    });
    logEvent("wiki.structure.auto", {
      owner: input.ownerId.slice(0, 8),
      placed: result.placed.length,
      skipped: skipped.length + result.skipped.length,
      batchId: result.batchId.slice(0, 8),
    });
    return {
      batchId: result.batchId,
      placed: result.placed.length,
      skipped: [...skipped, ...result.skipped],
    };
  } catch (error) {
    // 自动归位是派生动作：失败只记事件，不影响主题页已经写成功的事实。
    logEvent("wiki.structure.auto", {
      owner: input.ownerId.slice(0, 8),
      outcome: "error",
      reason: error instanceof Error ? error.message.slice(0, 120) : "unknown",
    });
    return { placed: 0, skipped: [] };
  }
}

/* ------------------------------ 撤销 ------------------------------ */

export type WikiUndoResult =
  | { ok: true; restored: number }
  | {
      ok: false;
      reason:
        | "batch-missing"
        | "has-later-changes"
        | "index-not-empty"
        | "undo-batch";
    };

/**
 * 按批次撤销导航变更（方案 §3.4）。
 *
 * 只允许撤销「最近一批、且这些节点此后没有新变更」的操作；撤销在同一事务内
 * 反向重放，并再校验一次父子关系。撤销本身也写审计，不删除历史。
 *
 * 新建索引的撤销只在该索引正文仍为空时删文档；用户已经写过内容就拒绝整批，
 * 避免"撤销把正文一起删了"。
 */
export async function undoWikiBatch(input: {
  ownerId: string;
  batchId: string;
  actorId?: string | null;
}): Promise<WikiUndoResult> {
  const cleanupKeys: string[] = [];
  const result: WikiUndoResult = await prisma.$transaction(async (tx): Promise<WikiUndoResult> => {
    const changes = await tx.wikiIndexChange.findMany({
      where: { ownerId: input.ownerId, batchId: input.batchId },
      orderBy: { createdAt: "asc" },
    });
    if (changes.length === 0) return { ok: false, reason: "batch-missing" };
    // 撤销记录本身不能再撤销：它的 beforePosition 为空，反向重放会误删节点。
    if (changes.some((change) => change.action === "undo")) {
      return { ok: false, reason: "undo-batch" };
    }

    const documentIds = [...new Set(changes.map((change) => change.documentId))];
    const latest = changes[changes.length - 1].createdAt;
    const later = await tx.wikiIndexChange.count({
      where: {
        ownerId: input.ownerId,
        documentId: { in: documentIds },
        createdAt: { gt: latest },
      },
    });
    if (later > 0) return { ok: false, reason: "has-later-changes" };

    // 先验证「新建索引」可撤销：有正文就整批拒绝，不做一半。
    for (const change of changes) {
      if (change.action !== "create-index") continue;
      const doc = await tx.document.findFirst({
        where: { id: change.documentId, ownerId: input.ownerId },
        select: { content: true },
      });
      if (!doc) continue;
      if (doc.content.trim() !== "") return { ok: false, reason: "index-not-empty" };
    }

    // 校验时需要「被移动节点」与「目标父节点」两份文档。此前只加载了被移动节点，
    // 导致恢复到非空父索引时永远命中 parent-missing，move 批次撤销恒为 0 处变更。
    const neededDocIds = new Set<string>(documentIds);
    for (const change of changes) {
      if (change.beforeParentId) neededDocIds.add(change.beforeParentId);
    }
    const documents = (
      await tx.document.findMany({
        where: { ownerId: input.ownerId, id: { in: [...neededDocIds] } },
        select: WIKI_NODE_DOC_SELECT,
      })
    ).map(toWikiNodeDocument);

    const undoBatchId = randomUUID();
    let restored = 0;
    for (const change of [...changes].reverse()) {
      if (change.action === "create-index") {
        const attachments = await tx.documentAttachment.findMany({
          where: { documentId: change.documentId },
          select: { storageKey: true },
        });
        cleanupKeys.push(...attachments.map((attachment) => attachment.storageKey));
        await tx.documentAttachment.deleteMany({ where: { documentId: change.documentId } });
        await tx.document.deleteMany({
          where: { id: change.documentId, ownerId: input.ownerId },
        });
        restored += 1;
        continue;
      }
      if (change.action === "lock" || change.action === "unlock") {
        await tx.wikiIndexNode.updateMany({
          where: { ownerId: input.ownerId, documentId: change.documentId },
          data: { locked: change.action === "unlock" },
        });
        restored += 1;
        continue;
      }
      if (change.beforePosition === null) {
        // 此前没有导航行：撤销 = 删除当前行。
        const removed = await tx.wikiIndexNode.deleteMany({
          where: { ownerId: input.ownerId, documentId: change.documentId },
        });
        restored += removed.count > 0 ? 1 : 0;
        continue;
      }
      const beforeParentId = change.beforeParentId ?? null;
      const validation = validateWikiNodeMove({
        rows: await tx.wikiIndexNode.findMany({
          where: { ownerId: input.ownerId },
          select: { documentId: true, parentId: true, position: true },
        }),
        documents,
        documentId: change.documentId,
        parentId: beforeParentId,
      });
      if (!validation.ok) continue;
      await tx.wikiIndexNode.upsert({
        where: { documentId: change.documentId },
        create: {
          documentId: change.documentId,
          ownerId: input.ownerId,
          parentId: beforeParentId,
          position: change.beforePosition,
          managedBy: "manual",
        },
        update: {
          parentId: beforeParentId,
          position: change.beforePosition,
          managedBy: "manual",
        },
      });
      restored += 1;
    }

    // 撤销本身留痕：反向动作记成一条新批次，不删除原历史。
    await audit(tx, {
      ownerId: input.ownerId,
      batchId: undoBatchId,
      documentId: documentIds[0],
      action: "undo",
      before: null,
      after: null,
      source: "manual",
      actorId: input.actorId,
    });
    logEvent("wiki.structure.undo", {
      owner: input.ownerId.slice(0, 8),
      batchId: input.batchId.slice(0, 8),
      restored,
    });
    return { ok: true, restored };
  });
  if (result.ok) await cleanupAttachmentFiles(cleanupKeys);
  return result;
}
