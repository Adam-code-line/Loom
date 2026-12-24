/**
 * 一次性回填主题页来源声明（主题页编译一致性方案 P0-1 / P0-6）。
 *
 * 为什么需要它：并入提案长期不写 `sourceDocIds`，于是主题页正文里已经有 `[doc_x]`
 * 引用，来源数 / 知识树 / 索引页却都没变。本脚本做两件事：
 *
 *   1. 清理派生来源：索引页 / 主题页 / 简报（含历史「简报」标签）不该当来源，
 *      之前正文引用 + 回填可能把它们写进声明层；
 *   2. 从正文解析引用，与现有声明求并集（只增不减，新增 id 必须真实、可见、非派生）。
 *
 *   npx tsx scripts/backfill-topic-sources.ts          # dry-run：只打印差异
 *   npx tsx scripts/backfill-topic-sources.ts --apply  # 写库并重建索引页
 *
 * 幂等：没有新增 / 没有派生来源时不会再产生写入。
 */
import { prisma } from "../src/lib/db";
import { parseStringArray } from "../src/lib/db-mappers";
import { syncDocumentSources } from "../src/lib/documents/sources";
import { ensureIndexPage } from "../src/lib/wiki/ensure-index";
import { derivedDocWhere } from "../src/lib/documents/taxonomy";
import {
  extractDocIdRefs,
  filterVisibleSourceIds,
  unionSourceDocIds,
} from "../src/lib/wiki/sources";

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");

  const [rows, derivedRows] = await Promise.all([
    prisma.document.findMany({
      where: { docKind: "synthesis" },
      select: {
        id: true,
        ownerId: true,
        title: true,
        inbox: true,
        content: true,
        sourceDocIds: true,
        autoSourceDocIds: true,
      },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.document.findMany({
      where: derivedDocWhere(),
      select: { id: true, title: true },
    }),
  ]);
  const derived = new Map(derivedRows.map((row) => [row.id, row.title]));

  const touchedOwners = new Set<string>();
  let changed = 0;
  let pruned = 0;
  let empty = 0;

  for (const row of rows) {
    const existing = parseStringArray(row.sourceDocIds ?? "[]");
    if (existing.length === 0) empty += 1;

    // 存量来源也要按「存在 + 可见 + 非派生」重算：幽灵 id、已撤权、
    // 主题页 / 索引页 / 简报都不能继续留在声明层。
    const validExisting =
      existing.length > 0 ? await filterVisibleSourceIds(row.ownerId, existing) : [];
    const validSet = new Set(validExisting);
    const invalid = existing.filter((id) => !validSet.has(id));
    const kept = validExisting;
    const known = new Set(kept);
    const refs = extractDocIdRefs(row.content).filter((id) => id !== row.id && !derived.has(id));
    const candidates = refs.filter((id) => !known.has(id));
    const visible = candidates.length > 0 ? await filterVisibleSourceIds(row.ownerId, candidates) : [];
    if (invalid.length === 0 && visible.length === 0) continue;

    const next = unionSourceDocIds(kept, visible, { excludeId: row.id });
    // 自动名册随来源集合收窄（被清掉的失效 / 派生来源不再标记为自动并入）。
    const nextAuto = parseStringArray(row.autoSourceDocIds ?? "[]").filter((id) =>
      next.includes(id),
    );
    changed += 1;
    touchedOwners.add(row.ownerId);
    const removedNote =
      invalid.length > 0
        ? `，移除失效/派生来源 ${invalid
            .map((id) => (derived.has(id) ? `《${derived.get(id)}》` : id))
            .join("、")}`
        : "";
    console.log(
      `${apply ? "写入" : "差异"} 《${row.title}》(${row.id})：来源 ${existing.length} → ${next.length}` +
        `${removedNote}${visible.length > 0 ? `，新增 ${visible.join(", ")}` : ""}` +
        `${row.inbox ? "（收件箱草稿）" : ""}`,
    );

    if (apply) {
      await prisma.$transaction(async (tx) => {
        await tx.document.update({
          where: { id: row.id },
          data: { sourceDocIds: JSON.stringify(next) },
        });
        // 关系层同步（R2）：repair 脚本也是写路径，不能只改 JSON 列。
        await syncDocumentSources(tx, row.id, next, nextAuto, "backfill");
      });
    }
    if (invalid.length > 0) pruned += 1;
  }

  if (apply) {
    for (const ownerId of touchedOwners) {
      const result = await ensureIndexPage(ownerId);
      console.log(`索引页重建 ${ownerId.slice(0, 8)} → ${result.outcome}`);
    }
  }

  console.log(
    `\n[loom] 主题页来源回填：检查 ${rows.length} 篇，${apply ? "写入" : "待写入"} ${changed} 篇，` +
      `清理失效/派生来源 ${pruned} 篇，无来源声明 ${empty} 篇${apply ? "" : "（dry-run，加 --apply 落库）"}`,
  );
}

main()
  .catch((error) => {
    console.error("主题页来源回填失败：", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
