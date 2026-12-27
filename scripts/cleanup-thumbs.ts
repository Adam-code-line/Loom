/**
 * 孤立缩略图清理（P2，图片画廊方案 §5.2 / 十·P2）。
 *
 * 缩略图是派生文件（`data/uploads/thumbs/<storageKey>.<宽度>.webp`），
 * 正常删除附件时 `removeAttachment` 会连带清掉；但手工改库、迁移中断、
 * 早期版本漏删都会留下无主文件。本脚本只删**没有附件行**的派生文件，
 * 绝不碰原件（`data/uploads/` 根下的原图）。
 *
 * 用法：
 *   npx tsx scripts/cleanup-thumbs.ts           # 只统计
 *   npx tsx scripts/cleanup-thumbs.ts --apply   # 确认后删除
 */
import "./_env";

import { readdir, unlink } from "node:fs/promises";
import path from "node:path";

import { prisma } from "../src/lib/db";
import { thumbRoot } from "../src/lib/documents/attachments";

const APPLY = process.argv.includes("--apply");
const SAMPLE_LIMIT = 15;
/** `<storageKey>.<320|480>.webp`（storageKey 自带原扩展名）。 */
const THUMB_NAME_RE = /^(.+\.(?:png|jpg|gif|webp|pdf|docx))\.(?:320|480)\.webp$/;

async function main() {
  const dir = thumbRoot();
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    console.log(`[loom] 缩略图目录不存在（还没生成过）：${dir}`);
    return;
  }

  const byKey = new Map<string, string[]>();
  let unknownFormat = 0;
  for (const file of files) {
    const match = THUMB_NAME_RE.exec(file);
    if (!match) {
      unknownFormat += 1;
      continue;
    }
    const list = byKey.get(match[1]) ?? [];
    list.push(file);
    byKey.set(match[1], list);
  }

  const keys = [...byKey.keys()];
  const existing = new Set<string>();
  // 分批查，避免 in (...) 过长；storageKey 有唯一索引。
  for (let index = 0; index < keys.length; index += 500) {
    const chunk = keys.slice(index, index + 500);
    const rows = await prisma.documentAttachment.findMany({
      where: { storageKey: { in: chunk } },
      select: { storageKey: true },
    });
    for (const row of rows) existing.add(row.storageKey);
  }

  const orphans = keys.filter((key) => !existing.has(key));
  const orphanFiles = orphans.flatMap((key) => byKey.get(key) ?? []);

  console.log(
    `[loom] 缩略图清理（${APPLY ? "删除" : "dry-run"}）：共 ${files.length} 个文件，` +
      `${keys.length} 个存储键，其中无主 ${orphans.length} 个（${orphanFiles.length} 个文件）` +
      (unknownFormat > 0 ? `，另有 ${unknownFormat} 个文件名不符合约定（不动）` : ""),
  );
  if (orphans.length > 0) {
    for (const key of orphans.slice(0, SAMPLE_LIMIT)) console.log(`  - ${key}`);
    if (orphans.length > SAMPLE_LIMIT) console.log(`  … 另有 ${orphans.length - SAMPLE_LIMIT} 个`);
  }
  if (!APPLY) {
    if (orphanFiles.length > 0) console.log("[loom] 确认无误后加 --apply 删除（只删派生文件，不动原件）");
    return;
  }

  let removed = 0;
  for (const file of orphanFiles) {
    try {
      await unlink(path.join(dir, file));
      removed += 1;
    } catch {
      // 并发删除 / 权限问题：跳过，不阻断整批。
    }
  }
  console.log(`[loom] 完成：删除 ${removed}/${orphanFiles.length} 个无主缩略图`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
