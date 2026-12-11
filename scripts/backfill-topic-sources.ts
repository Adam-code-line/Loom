/**
 * 一次性回填主题页来源声明（主题页编译一致性方案 P0-1 / P0-6）。
 *
 * 为什么需要它：并入提案长期不写 `sourceDocIds`，于是主题页正文里已经有 `[doc_x]`
 * 引用，来源数 / 知识树 / 索引页却都没变。本脚本从正文解析引用，与现有声明求并集：
 *
 *   npx tsx scripts/backfill-topic-sources.ts          # dry-run：只打印差异
 *   npx tsx scripts/backfill-topic-sources.ts --apply  # 写库并重建索引页
 *
 * 幂等：只处理"有新增来源"的主题页，重复执行不会再产生写入。
 * 只增不减：现有声明原样保留；新增 id 必须真实存在且对 owner 可见。
 */
import { prisma } from "../src/lib/db";
import { parseStringArray } from "../src/lib/db-mappers";
import { ensureIndexPage } from "../src/lib/wiki/ensure-index";
import {
  extractDocIdRefs,
  filterVisibleSourceIds,
  unionSourceDocIds,
} from "../src/lib/wiki/sources";

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");

  const rows = await prisma.document.findMany({
    where: { docKind: "synthesis" },
    select: {
      id: true,
      ownerId: true,
      title: true,
      inbox: true,
      content: true,
      sourceDocIds: true,
    },
    orderBy: { updatedAt: "desc" },
  });

  const touchedOwners = new Set<string>();
  let changed = 0;
  let empty = 0;

  for (const row of rows) {
    const existing = parseStringArray(row.sourceDocIds ?? "[]");
    if (existing.length === 0) empty += 1;

    const known = new Set(existing);
    const refs = extractDocIdRefs(row.content).filter((id) => id !== row.id);
    const candidates = refs.filter((id) => !known.has(id));
    if (candidates.length === 0) continue;

    const visible = await filterVisibleSourceIds(row.ownerId, candidates);
    if (visible.length === 0) continue;

    const next = unionSourceDocIds(existing, visible, { excludeId: row.id });
    changed += 1;
    touchedOwners.add(row.ownerId);
    console.log(
      `${apply ? "写入" : "差异"} 《${row.title}》(${row.id})：来源 ${existing.length} → ${next.length}，` +
        `新增 ${visible.join(", ")}${row.inbox ? "（收件箱草稿）" : ""}`,
    );

    if (apply) {
      await prisma.document.update({
        where: { id: row.id },
        data: { sourceDocIds: JSON.stringify(next) },
      });
    }
  }

  if (apply) {
    for (const ownerId of touchedOwners) {
      const result = await ensureIndexPage(ownerId);
      console.log(`索引页重建 ${ownerId.slice(0, 8)} → ${result.outcome}`);
    }
  }

  console.log(
    `\n[loom] 主题页来源回填：检查 ${rows.length} 篇，${apply ? "写入" : "待写入"} ${changed} 篇，` +
      `无来源声明 ${empty} 篇${apply ? "" : "（dry-run，加 --apply 落库）"}`,
  );
}

main()
  .catch((error) => {
    console.error("主题页来源回填失败：", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
