/**
 * 存量剪藏文档的图片回填（一次性维护脚本）。
 *
 * 背景：图片本地化能力（`localizeClipHtmlImages`）2026-12-22 才上线，
 * 此前的剪藏正文里是**源站外链**。源站一旦做防盗链或签名过期（byteimg 这类
 * 签名 CDN 很常见），正文就成了破图——表现为图片位置只剩文件名。
 *
 * 这个脚本把仍在正文里的 http(s) 图片重新下载、落成站内附件并改写为
 * `/api/attachments/<id>`；取不回来的保留原样并如实报告（诚实降级，不伪造）。
 *
 * 三条约束（与 `db:externalize-inline-images` 同一套）：
 *   1. **默认 dry-run**：只报告"哪篇、几张、哪些域名"；`--apply` 才落盘；
 *   2. **幂等**：只处理 http(s) 外链，已本地化的附件路径不会再匹配；
 *   3. **派生列不重算**：`stripInlineImages` 对任意图片 URL 给同一占位，
 *      外链换附件前后 blocks / searchText / 向量等价（AGENTS §5.4-11）。
 *
 * 用法：
 *   pnpm db:relocalize-clip-images
 *   pnpm db:relocalize-clip-images -- --apply
 */
import "./_env";

import { prisma } from "../src/lib/db";
import { discardStagedAttachments } from "../src/lib/documents/attachments";
import {
  collectMarkdownImageUrls,
  localizeClipImageUrls,
  rewriteMarkdownImages,
  type ClipImageStats,
} from "../src/lib/wiki/clip-images";

const APPLY = process.argv.includes("--apply");

function hostOf(url: string | null): string {
  if (!url) return "-";
  try {
    return new URL(url).host;
  } catch {
    return "-";
  }
}

function reasonText(stats: ClipImageStats): string {
  const reasons = Object.entries(stats.reasons ?? {})
    .map(([reason, count]) => `${reason}×${count}`)
    .join("、");
  return reasons || "无明细";
}

async function main(): Promise<void> {
  const docs = await prisma.document.findMany({
    where: { sourceType: "clip" },
    select: { id: true, ownerId: true, title: true, sourceUrl: true, content: true },
    orderBy: { createdAt: "asc" },
  });

  let withImages = 0;
  let docsChanged = 0;
  let imagesSaved = 0;
  let imagesUnrecoverable = 0;
  let docsBlocked = 0;

  for (const doc of docs) {
    const urls = collectMarkdownImageUrls(doc.content);
    if (urls.length === 0) continue;
    withImages += 1;
    const hosts = [...new Set(urls.map(hostOf))].join(", ");

    if (!APPLY) {
      console.log(`[dry-run] 《${doc.title}》：${urls.length} 张外链图（${hosts}）`);
      continue;
    }

    const { replacements, attachments, stats } = await localizeClipImageUrls(urls);
    imagesSaved += stats.localized;
    imagesUnrecoverable += stats.failed + stats.skipped;

    if (replacements.size === 0) {
      docsBlocked += 1;
      console.log(
        `[skip] 《${doc.title}》：${urls.length} 张全部取不回来（${reasonText(stats)}；` +
          `源 ${hostOf(doc.sourceUrl)}），正文保持原样`,
      );
      continue;
    }

    const next = rewriteMarkdownImages(doc.content, replacements);
    try {
      await prisma.$transaction(async (tx) => {
        // 只换正文：派生列对外链 / 附件 URL 等价（见文件头）。
        await tx.document.update({ where: { id: doc.id }, data: { content: next } });
        await tx.documentAttachment.createMany({
          data: attachments.map((attachment) => ({
            id: attachment.id,
            ownerId: doc.ownerId,
            documentId: doc.id,
            storageKey: attachment.storageKey,
            originalName: attachment.originalName,
            mime: attachment.mime,
            size: attachment.size,
            width: attachment.width ?? null,
            height: attachment.height ?? null,
            sha256: attachment.sha256 ?? null,
          })),
        });
      });
      docsChanged += 1;
      console.log(
        `[ok] 《${doc.title}》：本地化 ${stats.localized} 张` +
          (stats.failed + stats.skipped > 0 ? `，失败 ${stats.failed + stats.skipped} 张` : ""),
      );
    } catch (error) {
      // 事务回滚、附件行没落库：清掉本次暂存的磁盘文件，避免留无主文件。
      await discardStagedAttachments(attachments);
      console.error(
        `[error] 《${doc.title}》：落库失败（${error instanceof Error ? error.name : "unknown"}），已回滚`,
      );
    }
  }

  console.log("---- 汇总 ----");
  console.log(
    `剪藏文档 ${docs.length} 篇，含外链图 ${withImages} 篇` +
      (APPLY
        ? `；已回填 ${docsChanged} 篇 / ${imagesSaved} 张，不可恢复 ${imagesUnrecoverable} 张（${docsBlocked} 篇完全未变动）`
        : "；dry-run 未写库，确认后加 --apply"),
  );
  if (APPLY && docsBlocked > 0) {
    console.log("提示：源站签名过期 / 防盗链的图无法再取回，可删除该篇后按原链接重新剪藏。");
  }
}

void main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
