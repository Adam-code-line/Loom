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

import { randomUUID } from "node:crypto";

import { prisma } from "@/lib/db";
import { loadTopicIndex } from "@/lib/wiki/load";
import {
  buildWikiBackfillPlan,
  type WikiBackfillPlan,
  type WikiBackfillPlacement,
} from "@/lib/wiki/index-tree-backfill";
import { createWikiIndexInTx } from "@/lib/wiki/index-navigation";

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

/**
 * 为某个 owner 生成回填计划（dry-run 与 apply 共用）。
 *
 * 放在 IO 层而不是路由里：`WikiIndexNode` 只允许读模型 / 导航写路径 /
 * 回填 IO 访问，路由不得自己查关系行。
 */
export async function loadOwnerBackfillPlan(
  ownerId: string,
): Promise<WikiBackfillPlan> {
  const [bundle, rows] = await Promise.all([
    loadTopicIndex(ownerId, { full: true }),
    prisma.wikiIndexNode.findMany({
      where: { ownerId },
      select: {
        documentId: true,
        parentId: true,
        position: true,
        originKey: true,
      },
    }),
  ]);
  return buildWikiBackfillPlan({
    ownerId,
    topics: bundle.index.topics,
    categories: bundle.index.categories,
    indexes: bundle.indexes.map((doc) => ({ id: doc.id, title: doc.title })),
    rows,
  });
}

export async function applyWikiBackfillPlan(
  plan: WikiBackfillPlan,
): Promise<WikiBackfillApplyResult> {
  return prisma.$transaction(async (tx) => {
    const containerDocIds = new Map<string, string>();
    let createdIndexes = 0;
    let placedNodes = 0;
    let originKeys = 0;

    // 1. 缺失的 Folder 分类索引页：复用领域服务的建索引（同一套校验与审计），
    //    正文保持空；位置沿用回填计划，保证人工排好的根顺序不被重排。
    const batchId = randomUUID();
    for (const container of plan.containers) {
      if (container.documentId) {
        containerDocIds.set(container.key, container.documentId);
        continue;
      }
      const created = await createWikiIndexInTx(tx, {
        ownerId: plan.ownerId,
        title: container.title,
        position: container.position,
        originKey: container.originKey,
        source: "backfill",
        batchId,
      });
      if (!created.ok) continue;
      containerDocIds.set(container.key, created.documentId);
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
