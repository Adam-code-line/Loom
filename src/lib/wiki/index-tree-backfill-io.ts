/**
 * Wiki 索引树回填落库（docs/04-知识区与Wiki/Wiki统一索引树方案.md §10.2）。
 *
 * 只在脚本 `--apply` 时调用；每个 owner 一个事务：
 *   1. 为缺失的 Folder 分类创建索引页（正文为空，不覆盖任何用户正文）；
 *   2. 登记已有索引页的根节点；
 *   3. 放置尚未有导航位置的主题；
 *   4. 只补齐空的 originKey，不改人工移动过的位置。
 *
 * 全程不修改 Folder、标签、`sourceDocIds`、主题正文与普通文档正文。
 * 并发人工移动用 `createMany({ skipDuplicates: true })` 兜底：计划生成后
 * 若节点已被手工放置，本次不覆盖。
 */

import { prisma } from "@/lib/db";
import { docWriteData } from "@/lib/db-mappers";
import { INDEX_DOC_KIND } from "@/lib/documents/taxonomy";
import { createDoc } from "@/lib/documents/types";
import type {
  WikiBackfillPlan,
  WikiBackfillPlacement,
} from "@/lib/wiki/index-tree-backfill";

export interface WikiBackfillApplyResult {
  createdIndexes: number;
  placedNodes: number;
  originKeys: number;
  /** 分类键 → 实际索引 documentId（新建的在事务内生成）。 */
  containerDocIds: Record<string, string>;
}

function topicPlacementData(
  placement: WikiBackfillPlacement,
  ownerId: string,
  containerDocIds: Map<string, string>,
) {
  const parentId = placement.containerKey
    ? containerDocIds.get(placement.containerKey)
    : null;
  if (!parentId) return null;
  return {
    documentId: placement.documentId,
    ownerId,
    parentId,
    position: placement.position,
    originKey: null,
  };
}

export async function applyWikiBackfillPlan(
  plan: WikiBackfillPlan,
): Promise<WikiBackfillApplyResult> {
  return prisma.$transaction(async (tx) => {
    const containerDocIds = new Map<string, string>();
    let createdIndexes = 0;
    let placedNodes = 0;
    let originKeys = 0;

    // 1. 缺失的 Folder 分类索引页：建文档 + 根节点，正文保持空。
    for (const container of plan.containers) {
      if (container.documentId) {
        containerDocIds.set(container.key, container.documentId);
        continue;
      }
      const doc = createDoc({
        title: container.title,
        content: "",
        inbox: false,
      });
      const created = await tx.document.create({
        data: {
          ...docWriteData(doc),
          ownerId: plan.ownerId,
          docKind: INDEX_DOC_KIND,
        },
        select: { id: true },
      });
      containerDocIds.set(container.key, created.id);
      await tx.wikiIndexNode.create({
        data: {
          documentId: created.id,
          ownerId: plan.ownerId,
          parentId: null,
          position: container.position,
          originKey: container.originKey,
        },
      });
      createdIndexes += 1;
      placedNodes += 1;
    }

    // 2. 已有索引页登记为根节点：已存在的关系行不覆盖（skipDuplicates）。
    const rootPlacements = plan.placements.filter(
      (placement) => placement.kind === "index",
    );
    if (rootPlacements.length > 0) {
      const result = await tx.wikiIndexNode.createMany({
        data: rootPlacements.map((placement) => ({
          documentId: placement.documentId,
          ownerId: plan.ownerId,
          parentId: null,
          position: placement.position,
          originKey: placement.originKey ?? null,
        })),
        skipDuplicates: true,
      });
      placedNodes += result.count;
    }

    // 3. 未放置主题：父索引在事务内已能解析；已手工放置的节点不覆盖。
    const topicData = plan.placements
      .filter((placement) => placement.kind === "topic")
      .map((placement) =>
        topicPlacementData(placement, plan.ownerId, containerDocIds),
      )
      .filter((item): item is NonNullable<typeof item> => item !== null);
    if (topicData.length > 0) {
      const result = await tx.wikiIndexNode.createMany({
        data: topicData,
        skipDuplicates: true,
      });
      placedNodes += result.count;
    }

    // 4. 只补空 originKey；已有值（含人工 / 上次回填）一律不动。
    for (const update of plan.originKeyUpdates) {
      const result = await tx.wikiIndexNode.updateMany({
        where: {
          documentId: update.documentId,
          ownerId: plan.ownerId,
          originKey: null,
        },
        data: { originKey: update.originKey },
      });
      originKeys += result.count;
    }

    return {
      createdIndexes,
      placedNodes,
      originKeys,
      containerDocIds: Object.fromEntries(containerDocIds),
    };
  });
}
