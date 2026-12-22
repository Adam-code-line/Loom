import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

import { removeAttachment } from "./attachments";

/**
 * 文档删除的附件生命周期（网页剪藏整体优化方案 §6.3.7）。
 *
 * `DocumentAttachment.documentId` 的外键是 `ON DELETE SET NULL`：只删文档会把附件行
 * 变成孤儿且磁盘文件永久残留。所有「真删文档」的入口必须走这里：
 * 先在同一事务里删附件行 + 文档（失败一起回滚），提交后再尽力删盘；
 * 删盘失败不影响删稿，但要落事件留痕（不静默）。
 */

/** 事务提交后清理磁盘文件；返回实际删除/失败数，失败时打 `doc.delete` 事件。 */
export async function cleanupAttachmentFiles(
  storageKeys: string[],
): Promise<{ removed: number; failed: number }> {
  if (storageKeys.length === 0) return { removed: 0, failed: 0 };
  let removed = 0;
  let failed = 0;
  for (const key of storageKeys) {
    if (await removeAttachment(key)) removed += 1;
    else failed += 1;
  }
  logEvent("doc.delete", {
    outcome: failed > 0 ? "partial" : "ok",
    attachments: storageKeys.length,
    unlinkFailed: failed,
  });
  return { removed, failed };
}

/** 删除单份文档并清理其附件（所有附件，无论上传者是谁——文档没了，附件也不该留）。 */
export async function deleteDocumentWithAttachments(input: {
  id: string;
  ownerId: string;
}): Promise<{ count: number; storageKeys: string[] }> {
  const owned = await prisma.document.findFirst({
    where: { id: input.id, ownerId: input.ownerId },
    select: { id: true },
  });
  if (!owned) return { count: 0, storageKeys: [] };

  const attachments = await prisma.documentAttachment.findMany({
    where: { documentId: input.id },
    select: { storageKey: true },
  });
  const storageKeys = attachments.map((attachment) => attachment.storageKey);

  const count = await prisma.$transaction(async (tx) => {
    await tx.documentAttachment.deleteMany({ where: { documentId: input.id } });
    const result = await tx.document.deleteMany({
      where: { id: input.id, ownerId: input.ownerId },
    });
    return result.count;
  });
  if (count > 0) await cleanupAttachmentFiles(storageKeys);
  return { count, storageKeys };
}
