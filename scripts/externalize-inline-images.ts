/**
 * 存量文档内联图外置化（P2，图片画廊方案 §十·P2）。
 *
 * 背景：P2 之前定稿的用户贴图以 base64 内联在 `Document.content`，
 * 既撑大正文（单篇可达几 MB），也进不了图片画廊。新定稿已当场外置，
 * 这个脚本负责把**历史文档**补一遍。
 *
 * 三条约束：
 *   1. **默认 dry-run**：只统计"多少篇、多少张"；`--apply` 才落盘建附件、改写正文；
 *   2. **幂等**：只处理仍含 `data:image/` 的文档，搬过的不会再匹配；
 *   3. **派生列不动**：blocks / searchText / 向量都先过 `stripInlineImages`，
 *      外置前后等价；历史版本（DocumentRevision）保留原样不回写。
 *
 * 用法：
 *   npx tsx scripts/externalize-inline-images.ts
 *   npx tsx scripts/externalize-inline-images.ts --apply
 */
import "./_env";

import { prisma } from "../src/lib/db";
import {
  externalizeInlineImages,
  hasInlineImages,
} from "../src/lib/documents/image-externalize";

const APPLY = process.argv.includes("--apply");
const PAGE = 20;
const SAMPLE_LIMIT = 10;

/** 正文里的内联图张数（只数 markdown 图片语法里的 data URL）。 */
function countInlineImages(content: string): number {
  return content.match(/!\[[^\]]*\]\(data:image\//g)?.length ?? 0;
}

async function main() {
  let cursor: string | undefined;
  let scanned = 0;
  let docsChanged = 0;
  let imagesSaved = 0;
  let imagesFailed = 0;
  const samples: string[] = [];

  for (;;) {
    const rows = await prisma.document.findMany({
      where: { content: { contains: "data:image/" } },
      select: { id: true, ownerId: true, title: true, content: true },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;

    for (const row of rows) {
      if (!hasInlineImages(row.content)) continue;
      const count = countInlineImages(row.content);
      if (count === 0) continue;
      scanned += 1;
      if (samples.length < SAMPLE_LIMIT) {
        samples.push(`  《${row.title}》（${row.id}）：${count} 张`);
      }
      if (!APPLY) continue;

      const result = await externalizeInlineImages(row.content, {
        ownerId: row.ownerId,
        documentId: row.id,
      });
      if (result.saved === 0) {
        imagesFailed += result.failed;
        continue;
      }
      await prisma.document.update({
        where: { id: row.id },
        // 只换正文：派生列内外置前后等价（见文件头）。
        data: { content: result.content },
      });
      docsChanged += 1;
      imagesSaved += result.saved;
      imagesFailed += result.failed;
    }
    if (rows.length < PAGE) break;
  }

  console.log(
    `[loom] 内联图外置（${APPLY ? "写入" : "dry-run"}）：命中 ${scanned} 篇文档` +
      (APPLY
        ? `，改写 ${docsChanged} 篇，外置 ${imagesSaved} 张`
        : "，尚未改动任何文档") +
      (imagesFailed > 0 ? `，失败 ${imagesFailed} 张（保留原 data URL）` : ""),
  );
  if (samples.length > 0) {
    console.log(`[loom] 样例（最多 ${SAMPLE_LIMIT} 篇）：\n${samples.join("\n")}`);
    if (scanned > samples.length) console.log(`[loom] 另有 ${scanned - samples.length} 篇未列出`);
  }
  if (!APPLY && scanned > 0) {
    console.log("[loom] 确认无误后加 --apply（只搬图与改写正文，历史版本不回写）");
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
