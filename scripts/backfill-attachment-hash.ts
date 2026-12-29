/**
 * 附件哈希回填（图片存储与加载策略方案 P2，一次性维护脚本）。
 *
 * P2 之前落的附件行没有 `sha256`，巡检无法发现"文件被截断 / 手工替换"。
 * 这个脚本按 storageKey 读盘算哈希补上；文件缺失的行跳过并计入报告。
 *
 * 约束：
 *   - 默认 dry-run，`--apply` 才写库；
 *   - 只处理 `sha256 IS NULL` 的行，可重复执行（幂等）；
 *   - 不改 size / 宽高（那是 `db:backfill-attachment-meta` 的职责）。
 *
 * 用法：
 *   pnpm db:backfill-attachment-hash
 *   pnpm db:backfill-attachment-hash -- --apply
 */
import "./_env";

import { prisma } from "../src/lib/db";
import { readAttachment, sha256Hex } from "../src/lib/documents/attachments";

const APPLY = process.argv.includes("--apply");
const BATCH = 200;

async function main(): Promise<void> {
  let scanned = 0;
  let hashed = 0;
  let missing = 0;
  let lastId: string | null = null;

  for (;;) {
    const rows: Array<{ id: string; storageKey: string }> = await prisma.documentAttachment.findMany(
      {
        where: { sha256: null, ...(lastId ? { id: { gt: lastId } } : {}) },
        orderBy: { id: "asc" },
        take: BATCH,
        select: { id: true, storageKey: true },
      },
    );
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;

    for (const row of rows) {
      scanned += 1;
      try {
        // readAttachment 走同一路径校验（storageKey 非法会抛错，不会读到目录外）。
        const bytes = await readAttachment(row.storageKey);
        if (APPLY) {
          await prisma.documentAttachment.update({
            where: { id: row.id },
            data: { sha256: sha256Hex(bytes) },
          });
        }
        hashed += 1;
      } catch {
        missing += 1;
      }
    }
  }

  console.log(
    `[loom] ${APPLY ? "已执行" : "dry-run"}：扫描 ${scanned} 行，` +
      `可回填 ${hashed}，文件缺失 ${missing}`,
  );
  if (!APPLY && hashed > 0) {
    console.log("[loom] 确认无误后加 --apply 执行。");
  }
}

void main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
