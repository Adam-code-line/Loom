/**
 * 一次性修复：把库里标签的旧称统一改为「孤立」（术语统一，2026-12-26）。
 *
 * 改的是标签三列（`tags` / `aiTags` / `tagRejected`）与随之失效的检索列 `searchText`：
 * 标题与正文属于用户内容，不动（那是另一件事，得用户自己决定）。
 *
 * 三条约束（与 backfill-doc-tags 同款）：
 *   1. **默认 dry-run**：只打印差异，`--apply` 才写库；
 *   2. **幂等**：改完再跑没有匹配行，重复执行安全；
 *   3. **不动 `updatedAt`**：走 `applyAdoptedTags` 的 raw UPDATE——改标签不是用户编辑，
 *      推进 `updatedAt` 会让编辑器乐观锁失配、列表"最近编辑"排序乱跳。
 *
 * 用法：
 *   npx tsx scripts/rename-orphan-tag.ts           # 先看差异
 *   npx tsx scripts/rename-orphan-tag.ts --apply   # 确认后写入
 */
import { PrismaClient } from "@prisma/client";

import { parseTags } from "../src/lib/documents/tags";
import { applyAdoptedTags } from "../src/lib/documents/tags-write";
import { buildSearchText } from "../src/lib/search/tokenize";

const prisma = new PrismaClient();
const APPLY = process.argv.includes("--apply");
/** 旧称 → 新称：按子串替换，覆盖「孤立文档」以外的组合（如「孤立处理」）。 */
const FROM = "\u5b64\u513f";
const TO = "孤立";
/** dry-run 只列前 N 条差异，避免整库刷屏。 */
const SAMPLE_LIMIT = 20;

const renameAll = (tags: readonly string[]): string[] =>
  tags.map((tag) => tag.split(FROM).join(TO));

async function main() {
  const rows = await prisma.document.findMany({
    where: {
      OR: [
        { tags: { contains: FROM } },
        { aiTags: { contains: FROM } },
        { tagRejected: { contains: FROM } },
      ],
    },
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
  });

  let updated = 0;
  let failed = 0;
  const samples: string[] = [];
  const touched = new Set<string>();

  for (const row of rows) {
    const beforeTags = parseTags(row.tags);
    const beforeAi = parseTags(row.aiTags);
    const beforeRejected = parseTags(row.tagRejected);
    // 替换后再归一去重：同一份文档里可能同时有新旧两种写法。
    const tags = parseTags(renameAll(beforeTags));
    const aiTags = parseTags(renameAll(beforeAi));
    const tagRejected = parseTags(renameAll(beforeRejected));

    for (const tag of [...beforeTags, ...beforeAi, ...beforeRejected]) {
      if (tag.includes(FROM)) touched.add(tag);
    }

    const changed =
      JSON.stringify(tags) !== JSON.stringify(beforeTags) ||
      JSON.stringify(aiTags) !== JSON.stringify(beforeAi) ||
      JSON.stringify(tagRejected) !== JSON.stringify(beforeRejected);
    if (!changed) continue;

    if (samples.length < SAMPLE_LIMIT) {
      const diff = [
        tags.join(",") !== beforeTags.join(",") ? `tags: ${beforeTags.join("、")} → ${tags.join("、")}` : "",
        aiTags.join(",") !== beforeAi.join(",") ? `aiTags: ${beforeAi.join("、")} → ${aiTags.join("、")}` : "",
        tagRejected.join(",") !== beforeRejected.join(",")
          ? `tagRejected: ${beforeRejected.join("、")} → ${tagRejected.join("、")}`
          : "",
      ]
        .filter(Boolean)
        .join("；");
      samples.push(`  ${row.title}（${row.id}）：${diff}`);
    }
    if (!APPLY) continue;

    const ok = await applyAdoptedTags({
      docId: row.id,
      tags,
      // 检索列必须按改后的标签重算：漏了就会出现"标签改了、搜不到"。
      searchText: buildSearchText({
        title: row.title,
        content: row.content,
        summary: row.summary,
        tags,
      }),
      aiTags,
      tagRejected,
      // CAS：期间被 PATCH 改过就跳过，下次跑按新值重算，不覆盖用户改动。
      expectedTags: row.tags,
    });
    if (ok) updated += 1;
    else failed += 1;
  }

  console.log(
    `[loom] 标签改名（${APPLY ? "写入" : "dry-run"}）：命中文档 ${rows.length} 份，` +
      `待改 ${rows.length} 份` +
      (APPLY ? `，成功 ${updated} 份，跳过冲突 ${failed} 份` : ""),
  );
  if (touched.size > 0) {
    console.log(`[loom] 涉及的旧标签：${[...touched].map((t) => `「${t}」→「${t.split(FROM).join(TO)}」`).join("、")}`);
  }
  if (samples.length > 0) {
    console.log(`[loom] 差异样例（最多 ${SAMPLE_LIMIT} 条）：\n${samples.join("\n")}`);
    if (rows.length > samples.length) console.log(`[loom] 另有 ${rows.length - samples.length} 份未列出`);
  }
  if (!APPLY && rows.length > 0) {
    console.log("[loom] 确认无误后加 --apply 写入（幂等，重复执行安全）");
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
