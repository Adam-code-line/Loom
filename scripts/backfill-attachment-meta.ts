/**
 * 一次性回填：附件像素宽高（`DocumentAttachment.width/height`）。
 *
 * 为什么需要它：这两列是图片画廊（P0）新增的，用于瀑布流按真实比例占位。
 * 上传 / 剪藏两条写入路径上线后新图自带尺寸，**存量图得补这一遍**，
 * 否则老图在画廊里只能按默认比例占位，首屏会抖动。
 *
 * 三条约束：
 *   1. **默认 dry-run**：只打印统计与样例，`--apply` 才写库；
 *   2. **幂等**：只处理 `width` 为空的行，重复执行安全；
 *   3. **只读文件头**：解码元数据拿宽高，不改文件本体、不动 `updatedAt`。
 *
 * 用法：
 *   npx tsx scripts/backfill-attachment-meta.ts           # 先看差异
 *   npx tsx scripts/backfill-attachment-meta.ts --apply   # 确认后写入
 */
import "./_env";

import { prisma } from "../src/lib/db";
import { readAttachment } from "../src/lib/documents/attachments";
import { readImageSize } from "../src/lib/media/image-meta";

const APPLY = process.argv.includes("--apply");
const PAGE = 200;
/** dry-run 只列前 N 条，避免整库刷屏。 */
const SAMPLE_LIMIT = 20;

async function main() {
  let cursor: string | undefined;
  let scanned = 0;
  let filled = 0;
  let missing = 0;
  let undecodable = 0;
  const samples: string[] = [];

  for (;;) {
    const rows = await prisma.documentAttachment.findMany({
      // 只扫图片：PDF / docx 原文附件没有像素尺寸，不该被当成"缺尺寸"。
      where: { width: null, mime: { startsWith: "image/" } },
      select: { id: true, storageKey: true, originalName: true },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;

    for (const row of rows) {
      scanned += 1;
      let bytes: Buffer;
      try {
        bytes = await readAttachment(row.storageKey);
      } catch {
        // 元数据在、文件不在（手工清理 / 迁移遗漏）：跳过并计数，不阻断整批。
        missing += 1;
        continue;
      }
      const size = await readImageSize(bytes);
      if (!size) {
        undecodable += 1;
        continue;
      }
      filled += 1;
      if (samples.length < SAMPLE_LIMIT) {
        samples.push(`  ${row.originalName}（${row.id}）：${size.width}×${size.height}`);
      }
      if (!APPLY) continue;
      await prisma.documentAttachment.update({
        where: { id: row.id },
        data: { width: size.width, height: size.height },
      });
    }
    if (rows.length < PAGE) break;
  }

  console.log(
    `[loom] 附件尺寸回填（${APPLY ? "写入" : "dry-run"}）：扫描 ${scanned} 张，` +
      `可取尺寸 ${filled} 张` +
      (missing > 0 ? `，文件缺失 ${missing} 张` : "") +
      (undecodable > 0 ? `，无法解码 ${undecodable} 张` : ""),
  );
  if (samples.length > 0) {
    console.log(`[loom] 样例（最多 ${SAMPLE_LIMIT} 条）：\n${samples.join("\n")}`);
    if (filled > samples.length) console.log(`[loom] 另有 ${filled - samples.length} 张未列出`);
  }
  if (!APPLY && filled > 0) {
    console.log("[loom] 确认无误后加 --apply 写入（只补空值，重复执行安全）");
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
