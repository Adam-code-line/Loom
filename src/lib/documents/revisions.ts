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
/** 自动快照的备注（发布/回滚/定稿等有语义的时刻仍有各自备注）。 */
export const AUTO_NOTE = "自动版本";
export const MAX_AUTO_REVISIONS = 30;

/** 自动快照节流：距上次 ≥ 10 分钟，或正文长度差 ≥ 200 字（二选一）。 */
export const AUTO_SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;
export const AUTO_SNAPSHOT_MIN_CHARS = 200;

/**
 * 纯函数：这次保存是否值得落一条自动版本。
 *
 * 不做"每次 400ms 保存都写库"——历史是给"回看"用的，不是操作日志。
 * 两个触发条件：
 *   - 距上次自动版本 ≥ 10 分钟且内容确实变了（常规节流）；
 *   - 长度差 ≥ 200 字（大段粘贴/删除，等 10 分钟太久）。
 * 首条自动版本只在文档非空时落（空文档没有回看价值）。
 */
export function shouldAutoSnapshot({
  now,
  lastAt,
  lastContent,
  content,
}: {
  now: number;
  lastAt: number | null;
  lastContent: string | null;
  content: string;
}): boolean {
  if (!content) return false;
  if (lastAt === null || lastContent === null) return true;
  if (content === lastContent) return false;
  const elapsed = now - lastAt;
  const bigChange = Math.abs(content.length - lastContent.length) >= AUTO_SNAPSHOT_MIN_CHARS;
  return elapsed >= AUTO_SNAPSHOT_INTERVAL_MS || bigChange;
}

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
      chars: doc.content.length,
      authorId: authorId ?? null,
    },
    select: { id: true, createdAt: true },
  });

  await pruneRevisions(documentId);
  return row;
}

/**
 * 保存成功后按阈值落一条自动版本（§6.1）。
 *
 * 先读最近一条自动版本：未到期 / 内容没变就直接返回，不产生写库；
 * 到期才走 `snapshotDocument`（它自己会 prune）。
 */
export async function snapshotIfDue(
  documentId: string,
  authorId?: string,
): Promise<{ id: string; createdAt: Date } | null> {
  const doc = await prisma.document.findUnique({
    where: { id: documentId },
    select: { content: true },
  });
  if (!doc) return null;

  const last = await prisma.documentRevision.findFirst({
    where: { documentId, note: AUTO_NOTE },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true, content: true },
  });

  const due = shouldAutoSnapshot({
    now: Date.now(),
    lastAt: last?.createdAt.getTime() ?? null,
    lastContent: last?.content ?? null,
    content: doc.content,
  });
  if (!due) return null;

  return snapshotDocument(documentId, AUTO_NOTE, authorId);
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
