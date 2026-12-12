/**
 * Wiki 统一索引树首次回填（docs/04-知识区与Wiki/Wiki统一索引树方案.md §十）。
 *
 *   npx tsx scripts/wiki-index-backfill.ts                 # dry-run：只打印计划
 *   npx tsx scripts/wiki-index-backfill.ts --apply         # 写库并跑影子校验
 *   npx tsx scripts/wiki-index-backfill.ts <ownerId>       # 只处理一个用户
 *
 * 读取业务全集（`loadTopicIndex(..., { full: true })`），不使用 Wiki 首页展示上限。
 * dry-run 不写库；apply 每个 owner 一个事务，可重复执行（originKey / 已放置节点幂等）。
 * 不修改 Folder、标签、sourceDocIds、主题正文与普通文档正文。
 */

import { prisma } from "../src/lib/db";
import { loadTopicIndex } from "../src/lib/wiki/load";
import { loadWikiIndexTree } from "../src/lib/wiki/load-index-tree";
import {
  buildWikiBackfillPlan,
  compareWikiIndexTreeShadow,
  type WikiBackfillPlan,
} from "../src/lib/wiki/index-tree-backfill";
import { applyWikiBackfillPlan } from "../src/lib/wiki/index-tree-backfill-io";

function expectedIndexByTopic(
  plan: WikiBackfillPlan,
  containerDocIds: Record<string, string>,
): Map<string, string> {
  const containerById = new Map(plan.containers.map((item) => [item.key, item]));
  const expected = new Map<string, string>();
  for (const placement of plan.placements) {
    if (placement.kind !== "topic" || !placement.containerKey) continue;
    const container = containerById.get(placement.containerKey);
    const indexId =
      container?.documentId ?? containerDocIds[placement.containerKey];
    if (indexId) expected.set(placement.documentId, indexId);
  }
  return expected;
}

function skipSummary(plan: WikiBackfillPlan): string {
  const counts = new Map<string, number>();
  for (const item of plan.skipped) {
    counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
  }
  if (counts.size === 0) return "无";
  return [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([reason, count]) => `${reason} ${count}`)
    .join("、");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const ownerId = args.find((arg) => !arg.startsWith("--"));

  const owners = ownerId
    ? await prisma.user.findMany({ where: { id: ownerId }, select: { id: true } })
    : await prisma.user.findMany({ select: { id: true }, take: 200 });

  if (owners.length === 0) {
    console.log("没有用户，跳过。");
    return;
  }

  let failed = false;
  for (const owner of owners) {
    const [bundle, rows] = await Promise.all([
      loadTopicIndex(owner.id, { full: true }),
      prisma.wikiIndexNode.findMany({
        where: { ownerId: owner.id },
        select: {
          documentId: true,
          parentId: true,
          position: true,
          originKey: true,
        },
      }),
    ]);

    const plan = buildWikiBackfillPlan({
      ownerId: owner.id,
      topics: bundle.index.topics,
      categories: bundle.index.categories,
      indexes: bundle.indexes.map((doc) => ({ id: doc.id, title: doc.title })),
      rows,
    });

    const { stats } = plan;
    console.log(
      `\n${owner.id.slice(0, 8)}：主题 ${stats.topics} · 本次放置 ${stats.placedTopics} · ` +
        `未归入 ${stats.unplacedTopics} · 新建索引 ${stats.indexesToCreate} · 登记索引 ${stats.indexesRegistered}`,
    );
    console.log(`  跳过：${skipSummary(plan)}`);
    if (plan.originKeyUpdates.length > 0) {
      console.log(`  补 originKey：${plan.originKeyUpdates.length} 个`);
    }
    for (const container of plan.containers) {
      console.log(
        `  索引「${container.title}」← ${container.key}（${
          container.documentId ? `复用 ${container.documentId.slice(0, 8)}` : "新建"
        }${container.hasNode ? "，已有节点" : ""}）`,
      );
    }

    if (!apply) {
      console.log("  dry-run：未写库；加 --apply 落库。");
      continue;
    }

    const applied = await applyWikiBackfillPlan(plan);
    console.log(
      `  写入：新建索引 ${applied.createdIndexes}、节点 ${applied.placedNodes}、` +
        `originKey ${applied.originKeys}`,
    );

    const tree = await loadWikiIndexTree(owner.id);
    const comparison = compareWikiIndexTreeShadow({
      topics: bundle.index.topics,
      tree,
      expectedIndexByTopic: expectedIndexByTopic(plan, applied.containerDocIds),
    });
    if (comparison.ok) {
      console.log("  影子校验：通过（主题无丢失、来源无丢失、路径符合预期）");
    } else {
      failed = true;
      console.log(
        `  影子校验：失败（缺失主题 ${comparison.missingTopics.length}、` +
          `多出主题 ${comparison.extraTopics.length}、` +
          `路径不符 ${comparison.misplacedTopics.length}、` +
          `来源丢失 ${comparison.missingSources.length}）`,
      );
      for (const item of comparison.misplacedTopics.slice(0, 10)) {
        console.log(
          `    ${item.topicId} 预期在 ${item.expectedIndexId}，实际路径 ${item.actualPath.join(" > ")}`,
        );
      }
    }
  }

  if (failed) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error("Wiki 索引树回填失败：", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
