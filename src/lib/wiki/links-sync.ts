import { prisma } from "@/lib/db";
import { parseWikiLinks } from "@/lib/wiki/wiki-links";

/**
 * 双链派生表的写入点（智库实施方案 P3："反链表，写入点一起算"）。
 *
 * content 每次实质落库（新建或改写）都全量重算该文档的出链：
 * parse → 按标题解析目标 id → deleteMany + createMany（幂等，重写即对齐）。
 * 解析只在 **owner 名下**找（含草稿）——双链不跨用户。
 *
 * 为什么不等 SQL：[[ ]] 要围栏感知（``` 里的 [[ ]] 不是链接），SQL 表达不了
 * 这个词法，应用层重算是唯一诚实做法（方案拍板③）。
 *
 * 失败语义：同步失败**不抛**——双链是派生数据，链断了不该挡住正文保存
 * （与 searchText 派生列同一思路，但 searchText 在事务里、这里独立兜底）。
 */

export async function syncDocumentLinks(
  documentId: string,
  ownerId: string,
  content: string,
): Promise<void> {
  try {
    const refs = parseWikiLinks(content);
    await prisma.documentLink.deleteMany({ where: { sourceId: documentId } });
    if (refs.length === 0) return;

    const targets = refs.map((r) => r.target);
    const rows = await prisma.document.findMany({
      where: { ownerId, title: { in: targets } },
      select: { id: true, title: true },
    });
    const byTitle = new Map(rows.map((r) => [r.title, r.id]));

    const data = refs.flatMap((ref) => {
      const targetId = byTitle.get(ref.target) ?? null;
      // 自链不算：文档链到自己没有信息量，ghost 也不留。
      if (targetId === documentId) return [];
      return [
        {
          sourceId: documentId,
          targetId,
          targetTitle: ref.target,
          resolved: targetId !== null,
        },
      ];
    });
    if (data.length > 0) {
      await prisma.documentLink.createMany({ data, skipDuplicates: true });
    }
  } catch {
    // 派生数据失败静默：正文已保存成功，反链下次改写时会对齐。
  }
}
