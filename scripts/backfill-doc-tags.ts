/**
 * 一次性回填：把存量 `aiTags`（AI 建议快照）并入有效标签 `tags`。
 *
 * 为什么需要它：旧模型里 AI 建议与人工标签分列，用户不点「采纳」就不生效。
 * 新模型（docs/03-文档系统与协作/文档标签自动采用与主题编译联动方案.md）里
 * `tags` 是唯一有效标签，AI 的标签应当直接并进来——存量文档得补这一遍，
 * 否则列表 / 筛选 / 检索 / 主题归属对老文档仍然是"没标签"。
 *
 * 三条约束：
 *   1. **默认 dry-run**：只打印差异，`--apply` 才写库；
 *   2. **幂等**：只增不删 + 归一去重，重复跑第二次没有新增就不写；
 *   3. **不动 `updatedAt`**：走 `applyAdoptedTags` 的 raw UPDATE——回填不是用户编辑，
 *      推进 `updatedAt` 会让编辑器乐观锁失配、列表"最近编辑"排序乱跳。
 *
 * 用法：
 *   npx tsx scripts/backfill-doc-tags.ts           # 先看差异
 *   npx tsx scripts/backfill-doc-tags.ts --apply   # 确认后写入
 */
import { PrismaClient } from "@prisma/client";

import { parseStringArray } from "../src/lib/db-mappers";
import { mergeAdoptedTags, parseTags } from "../src/lib/documents/tags";
import { applyAdoptedTags } from "../src/lib/documents/tags-write";
import { buildSearchText } from "../src/lib/search/tokenize";

const prisma = new PrismaClient();
const APPLY = process.argv.includes("--apply");
const PAGE = 200;
/** dry-run 只列前 N 条差异，避免整库刷屏。 */
const SAMPLE_LIMIT = 20;

async function main() {
  let cursor: string | undefined;
  let scanned = 0;
  let targets = 0;
  let adopted = 0;
  let addedTags = 0;
  let failed = 0;
  const samples: string[] = [];

  for (;;) {
    const rows = await prisma.document.findMany({
      // 只扫"有 AI 建议"的行：空快照的文档没有可并入的东西。
      where: { aiTags: { not: "[]" } },
      select: {
        id: true,
        title: true,
        content: true,
        summary: true,
        tags: true,
        aiTags: true,
        tagRejected: true,
      },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;

    for (const row of rows) {
      scanned += 1;
      const { tags, added } = mergeAdoptedTags(
        parseTags(row.tags),
        parseStringArray(row.aiTags),
        parseTags(row.tagRejected),
      );
      if (added.length === 0) continue;
      targets += 1;
      if (samples.length < SAMPLE_LIMIT) {
        samples.push(`  ${row.title}（${row.id}）：+${added.join("、")}`);
      }
      if (!APPLY) continue;

      const ok = await applyAdoptedTags({
        docId: row.id,
        tags,
        // 检索列必须按合并后的标签重算：漏了就会出现"标签在、搜不到"。
        searchText: buildSearchText({
          title: row.title,
          content: row.content,
          summary: row.summary,
          tags,
        }),
        expectedTags: row.tags,
      });
      if (ok) {
        adopted += 1;
        addedTags += added.length;
      } else {
        // CAS 未命中 = 期间被 PATCH 改过；下次跑会按新值重算，不覆盖用户改动。
        failed += 1;
      }
    }
    if (rows.length < PAGE) break;
  }

  console.log(
    `[loom] 标签回填（${APPLY ? "写入" : "dry-run"}）：扫描有 AI 建议的文档 ${scanned} 份，` +
      `可并入 ${targets} 份` +
      (APPLY ? `，成功 ${adopted} 份（新增标签 ${addedTags} 条），跳过冲突 ${failed} 份` : ""),
  );
  if (samples.length > 0) {
    console.log(`[loom] 差异样例（最多 ${SAMPLE_LIMIT} 条）：\n${samples.join("\n")}`);
    if (targets > samples.length) console.log(`[loom] 另有 ${targets - samples.length} 份未列出`);
  }
  if (!APPLY && targets > 0) {
    console.log("[loom] 确认无误后加 --apply 写入（只增不删，重复执行安全）");
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
