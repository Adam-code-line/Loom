import { prisma } from "@/lib/db";
import { deriveDocumentBlocks } from "@/lib/db-mappers";

/**
 * 文档版本（`DocumentRevision`）的写入规则。
 *
 * 只在**有语义的时刻**存整份快照：手动保存版本、回滚前、发布、（可选）定稿。
 * 不跟着每次自动保存写——400ms 防抖已经把按键合并了，逐次写等于把数据库当日志。
 *
 * 保留策略：自动版本最多 30 条（超出删最旧），**手动版本永久保留**。
 * "手动"是用户明确表达的"这一版我要留着"，自动清理不该碰它。
 */

export const MANUAL_NOTE = "手动版本";
export const MAX_AUTO_REVISIONS = 30;

/**
 * 存一条当前内容的快照；文档不存在时返回 null（调用方决定报 404 还是忽略）。
 *
 * `authorId`（团队协作 P1）：**谁**存的这版——owner 自己存也记名（版本抽屉
 * 显示"谁"，将来多人编辑时这条链路已经就位）；从对话定稿/发布/回滚这些
 * 系统路径也传当时操作的用户 id，不留匿名行。
 */
export async function snapshotDocument(
  documentId: string,
  note: string,
  authorId?: string,
): Promise<{ id: string; createdAt: Date } | null> {
  const doc = await prisma.document.findUnique({
    where: { id: documentId },
    select: { content: true },
  });
  if (!doc) return null;

  const row = await prisma.documentRevision.create({
    data: {
      documentId,
      content: doc.content,
      blocks: deriveDocumentBlocks(doc.content),
      note,
      authorId: authorId ?? null,
    },
    select: { id: true, createdAt: true },
  });

  await pruneRevisions(documentId);
  return row;
}

/**
 * 只清理自动版本。`skip: MAX_AUTO_REVISIONS` 之后的行就是"第 31 条及更旧"。
 * 手动版本不在 where 里，天然不受影响。
 */
export async function pruneRevisions(documentId: string): Promise<number> {
  const stale = await prisma.documentRevision.findMany({
    where: { documentId, note: { not: MANUAL_NOTE } },
    orderBy: { createdAt: "desc" },
    skip: MAX_AUTO_REVISIONS,
    select: { id: true },
  });
  if (stale.length === 0) return 0;

  const result = await prisma.documentRevision.deleteMany({
    where: { id: { in: stale.map((row) => row.id) } },
  });
  return result.count;
}
