import { prisma } from "@/lib/db";
import {
  removeAttachment,
  saveAttachment,
  validateImageUpload,
} from "@/lib/documents/attachments";
import type { MessageImage } from "@/lib/extensions/types";
import { readImageSize } from "@/lib/media/image-meta";
import {
  messageImageBytes,
  normalizeMessageImages,
} from "@/lib/media/message-image";
import { logEvent } from "@/lib/observability";

/**
 * 消息图片的落库外置（图片存储与加载策略方案 §3.3 / P1）。
 *
 * 消息由客户端声明式同步（`POST /api/conversations/[id]/messages`），
 * 这里在写库前把 `dataUrl` 图片搬成附件行，JSON 里只留附件引用——
 * **DB 不再存 base64**，但前端请求链路（粘贴 → 压缩 → 发送）完全不变。
 *
 * 三条边界：
 *   1. 幂等：同一消息重复 upsert 时，同下标、同 mime、同字节的附件直接复用，
 *      不产生重复文件（消息 id 稳定，用户消息不提供编辑，重复只来自重试）；
 *   2. 单张失败保留 dataUrl（消息不丢图），只计数并留痕；
 *   3. 附件行 `documentId` 为空：定稿时再由 `linkMessageImagesToDocument` 关联。
 */

export interface PersistMessageImagesResult {
  images: MessageImage[];
  created: number;
  reused: number;
  failed: number;
}

/** 落库前外置：dataUrl → 附件行；已有引用原样保留。 */
export async function persistMessageImages(
  images: MessageImage[] | undefined,
  ctx: { ownerId: string; existing?: MessageImage[] | null },
): Promise<PersistMessageImagesResult> {
  const incoming = normalizeMessageImages(images);
  if (incoming.length === 0) return { images: [], created: 0, reused: 0, failed: 0 };

  const existing = normalizeMessageImages(ctx.existing ?? null);

  // 可复用判定需要旧附件的真实字节数：一次批量取回，不做 N+1。
  const existingIds = existing.flatMap((image) =>
    image.attachmentId ? [image.attachmentId] : [],
  );
  const sizeById = new Map<string, { size: number; mime: string }>();
  if (existingIds.length > 0) {
    const rows = await prisma.documentAttachment.findMany({
      where: { id: { in: existingIds }, ownerId: ctx.ownerId },
      select: { id: true, size: true, mime: true },
    });
    for (const row of rows) sizeById.set(row.id, { size: row.size, mime: row.mime });
  }

  const out: MessageImage[] = [];
  let created = 0;
  let reused = 0;
  let failed = 0;

  for (let index = 0; index < incoming.length; index += 1) {
    const image = incoming[index];
    if (image.attachmentId || !image.dataUrl) {
      out.push(image);
      continue;
    }

    // 幂等复用：同下标的旧引用 + mime/字节一致，说明是同一条消息的重试。
    const prior = existing[index];
    if (prior?.attachmentId && !prior.dataUrl) {
      const known = sizeById.get(prior.attachmentId);
      if (
        known &&
        known.mime === image.mimeType &&
        known.size === messageImageBytes(image)
      ) {
        out.push({ ...image, attachmentId: prior.attachmentId, dataUrl: undefined });
        reused += 1;
        continue;
      }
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
        const row = await prisma.documentAttachment.create({
          data: {
            ownerId: ctx.ownerId,
            documentId: null,
            storageKey,
            originalName: `对话附图.${checked.ext}`.slice(0, 200),
            mime: checked.mime,
            size: bytes.byteLength,
            width: dims?.width ?? image.width ?? null,
            height: dims?.height ?? image.height ?? null,
            sha256,
          },
          select: { id: true },
        });
        attachmentId = row.id;
      } catch (error) {
        // 行写失败要把刚落的文件清掉，避免无主半截文件。
        await removeAttachment(storageKey);
        throw error;
      }
      out.push({ ...image, attachmentId, dataUrl: undefined });
      created += 1;
    } catch {
      // 单张失败保留 dataUrl：消息仍可读，只是这张没进附件表（下次保存会重试）。
      out.push(image);
      failed += 1;
    }
  }

  if (created > 0 || failed > 0) {
    logEvent("message.image.persist", {
      result: failed > 0 ? "partial" : "ok",
      created,
      reused,
      failed,
    });
  }
  return { images: out, created, reused, failed };
}

