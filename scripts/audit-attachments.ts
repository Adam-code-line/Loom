/**
 * 附件巡检（图片存储与加载策略方案 §3.6 / P2）。
 *
 * 盘 `data/uploads/` 与表 `DocumentAttachment` 双向比对，报告五类问题：
 * 无主文件 / 文件缺失 / 大小不符 / 哈希不符 / 缺尺寸（图片没有宽高）。
 *
 * 三条约束：
 *   1. **默认 dry-run**：只报告；`--apply` 只删"无主且超过 24h"的文件（暂存态留窗口）；
 *   2. **从不删行**：文件缺失 / 大小不符 / 哈希不符只报告，人工确认后再处理；
 *   3. **派生目录不碰**：`thumbs/` 由 `db:cleanup-thumbs` 管，本脚本只看原件。
 *
 * 用法：
 *   pnpm db:audit-attachments
 *   pnpm db:audit-attachments -- --apply
 */
import "./_env";

import { readdir, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";

import { prisma } from "../src/lib/db";
import { sha256Hex, uploadRoot } from "../src/lib/documents/attachments";
import { auditAttachments } from "../src/lib/media/attachment-audit";
import { logEvent } from "../src/lib/observability";

const APPLY = process.argv.includes("--apply");
const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;
const SAMPLE_LIMIT = 10;

async function main(): Promise<void> {
  const rows = await prisma.documentAttachment.findMany({
    select: {
      id: true,
      storageKey: true,
      size: true,
      sha256: true,
      mime: true,
      width: true,
      height: true,
      frozenAt: true,
    },
  });
  const rowByKey = new Map(rows.map((row) => [row.storageKey, row]));

  const root = uploadRoot();
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const files: Array<{
    storageKey: string;
    bytes: number;
    mtimeMs: number;
    sha256?: string;
  }> = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue; // thumbs/ 等目录不归本脚本管
    const storageKey = entry.name;
    try {
      const info = await stat(path.join(root, storageKey));
      const row = rowByKey.get(storageKey);
      // 只在行上有哈希时才算（无主的文件没必要读一遍再删）。
      const sha256 = row?.sha256
        ? sha256Hex(await readFile(path.join(root, storageKey)))
        : undefined;
      files.push({ storageKey, bytes: info.size, mtimeMs: info.mtimeMs, sha256 });
    } catch {
      // 扫描期间被删：直接跳过。
    }
  }

  const report = auditAttachments(rows, files, {
    now: Date.now(),
    orphanGraceMs: ORPHAN_GRACE_MS,
    // 分享冻结过的文件（frozenAt 非空）永不删：宁可留无主文件，也不让已发布页面的图消失。
    protectedKeys: new Set(
      rows.flatMap((row) => (row.frozenAt ? [row.storageKey] : [])),
    ),
  });

  const counts = {
    files: files.length,
    rows: rows.length,
    orphan: report.orphans.length,
    deletable: report.deletable.length,
    missing: report.missing.length,
    sizeMismatch: report.sizeMismatch.length,
    hashMismatch: report.hashMismatch.length,
    metaMissing: report.metaMissing.length,
  };

  console.log(
    `[loom] 附件巡检：盘 ${counts.files} 个文件 / 表 ${counts.rows} 行\n` +
      `  无主 ${counts.orphan}（可删 ${counts.deletable}）· 缺失 ${counts.missing} · ` +
      `大小不符 ${counts.sizeMismatch} · 哈希不符 ${counts.hashMismatch} · 缺尺寸 ${counts.metaMissing}`,
  );
  for (const item of report.orphans.slice(0, SAMPLE_LIMIT)) {
    console.log(`  [无主] ${item.storageKey}（${item.bytes} B）`);
  }
  for (const item of report.missing.slice(0, SAMPLE_LIMIT)) {
    console.log(`  [缺失] ${item.attachmentId} → ${item.storageKey}`);
  }
  for (const item of report.sizeMismatch.slice(0, SAMPLE_LIMIT)) {
    console.log(`  [大小] ${item.storageKey}：表 ${item.db} / 盘 ${item.disk}`);
  }
  for (const item of report.hashMismatch.slice(0, SAMPLE_LIMIT)) {
    console.log(`  [哈希] ${item.storageKey}（文件被替换或被截断？）`);
  }

  logEvent("attachment.audit", { apply: APPLY, ...counts });

  if (!APPLY) {
    if (counts.deletable > 0) {
      console.log("[loom] 确认无误后加 --apply 删除过期无主文件。");
    }
    return;
  }

  // 删前再核一次：扫描与删除之间可能刚好被关联上（暂存落库）。
  let removed = 0;
  for (const item of report.deletable) {
    const stillRow = await prisma.documentAttachment.findUnique({
      where: { storageKey: item.storageKey },
      select: { id: true },
    });
    if (stillRow) continue;
    try {
      await unlink(path.join(root, item.storageKey));
      removed += 1;
    } catch {
      // 已被手工删除：幂等。
    }
  }
  console.log(`[loom] 已删除 ${removed}/${counts.deletable} 个无主文件`);
}

void main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
