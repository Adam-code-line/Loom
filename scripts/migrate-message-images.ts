/**
 * 存量消息图片外置（一次性维护脚本，图片存储与加载策略方案 §P1）。
 *
 * 背景：P1 之前对话贴图以 base64 直接存在 `Message.attachments`（Postgres 列）。
 * 新消息已在落库时外置成附件行，这个脚本把历史消息里的 dataUrl 搬到
 * `data/uploads/` + `DocumentAttachment`，JSON 只留附件引用。
 *
 * 三条约束（与 `db:relocalize-clip-images` 同一套）：
 *   1. **默认 dry-run**：只报告"多少条消息、多少张图"；`--apply` 才落盘；
 *   2. **幂等**：已经是附件引用的消息不会再匹配（`dataUrl` 已不存在）；
 *   3. **可回滚**：`--backup <文件>` 先把原 attachments JSON 逐行导出，
 *      需要回滚时按该文件写回即可（脚本不提供自动回滚）。
 *
 * 用法：
 *   pnpm db:migrate-message-images
 *   pnpm db:migrate-message-images -- --apply --backup data/backups/message-images.jsonl
 */
import "./_env";

import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { prisma } from "../src/lib/db";
import {
  removeAttachment,
  saveAttachment,
  validateImageUpload,
} from "../src/lib/documents/attachments";
import { readImageSize } from "../src/lib/media/image-meta";
import { normalizeMessageImages } from "../src/lib/media/message-image";
import { logEvent } from "../src/lib/observability";

const APPLY = process.argv.includes("--apply");

/** `--backup <path>`：把改动前的 JSON 逐行导出（JSONL，一行一条消息）。 */
function backupPath(): string | null {
  const index = process.argv.indexOf("--backup");
  if (index === -1) return null;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : null;
}

const BATCH = 100;

async function main(): Promise<void> {
  const backup = backupPath();
  let backupReady = false;

  let scanned = 0;
  let messagesChanged = 0;
  let imagesSaved = 0;
  let imagesFailed = 0;
  let lastId: string | null = null;

  for (;;) {
    const rows: Array<{
      id: string;
      attachments: string | null;
      conversation: { ownerId: string };
    }> = await prisma.message.findMany({
      where: {
        attachments: { contains: '"dataUrl"' },
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      orderBy: { id: "asc" },
      take: BATCH,
      select: {
        id: true,
        attachments: true,
        conversation: { select: { ownerId: true } },
      },
    });
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;

    for (const row of rows) {
      scanned += 1;
      const images = normalizeMessageImages(
        (() => {
          try {
            return JSON.parse(row.attachments ?? "[]") as unknown;
          } catch {
            return [];
          }
        })(),
      );
      const hasDataUrl = images.some((image) => Boolean(image.dataUrl));
      if (!hasDataUrl) continue;

      if (backup && !backupReady) {
        await mkdir(path.dirname(path.resolve(backup)), { recursive: true });
        await writeFile(backup, "");
        backupReady = true;
      }
      if (backup) {
        await appendFile(
          backup,
          `${JSON.stringify({ messageId: row.id, attachments: row.attachments })}\n`,
        );
      }
      if (!APPLY) {
        messagesChanged += 1;
        imagesSaved += images.filter((image) => image.dataUrl).length;
        continue;
      }

      const next = [];
      let changed = false;
      for (const image of images) {
        if (!image.dataUrl) {
          next.push(image);
          continue;
        }
        try {
          const base64 = image.dataUrl.slice(image.dataUrl.indexOf(",") + 1);
          const bytes = Buffer.from(base64, "base64");
          const checked = validateImageUpload(bytes);
          if (!checked.ok) throw new Error(checked.error);

          const dims = await readImageSize(bytes);
          const { storageKey, sha256 } = await saveAttachment(bytes, checked.ext);
          let attachmentId: string;
          try {
            const created = await prisma.documentAttachment.create({
              data: {
                ownerId: row.conversation.ownerId,
                documentId: null,
                storageKey,
                originalName: `对话附图.${checked.ext}`,
                mime: checked.mime,
                size: bytes.byteLength,
                width: dims?.width ?? image.width ?? null,
                height: dims?.height ?? image.height ?? null,
                sha256,
              },
              select: { id: true },
            });
            attachmentId = created.id;
          } catch (error) {
            await removeAttachment(storageKey);
            throw error;
          }
          next.push({ ...image, attachmentId, dataUrl: undefined });
          imagesSaved += 1;
          changed = true;
        } catch {
          // 单张失败保留 dataUrl：消息仍可读，报告里如实计数。
          next.push(image);
          imagesFailed += 1;
        }
      }

      if (changed) {
        await prisma.message.update({
          where: { id: row.id },
          data: { attachments: JSON.stringify(next) },
        });
        messagesChanged += 1;
      }
    }
  }

  logEvent("message.image.migrate", {
    result: imagesFailed > 0 ? "partial" : "ok",
    apply: APPLY,
    scanned,
    messagesChanged,
    imagesSaved,
    imagesFailed,
  });

  console.log(
    `[loom] ${APPLY ? "已执行" : "dry-run"}：扫描 ${scanned} 条含附件消息，` +
      `改动 ${messagesChanged} 条，外置 ${imagesSaved} 张，失败 ${imagesFailed} 张` +
      `${backup ? `（备份：${backup}）` : ""}`,
  );
  if (!APPLY && messagesChanged > 0) {
    console.log("[loom] 确认无误后加 --apply 执行；建议同时 --backup <文件>。");
  }
}

void main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
