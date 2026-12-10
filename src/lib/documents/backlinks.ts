/**
 * 反链取数（阅读页正文区与阅读左栏共用一套口径）。
 *
 * 只取 resolved 的双链来源；排除索引页（索引页会自动链到全部主题页，
 * 否则每篇主题页都有一条「知识库索引」的反链噪音）；草稿不出站。
 * 可见性由调用方传入的 viewerId 收口：链接我的文档可能已删除或不再共享。
 */

import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";

export interface BacklinkItem {
  id: string;
  title: string;
  excerpt: string;
  updatedAt: number;
}

export async function loadBacklinks(
  viewerId: string,
  docId: string,
  take = 50,
): Promise<BacklinkItem[]> {
  const vis = await loadVisibility(viewerId);

  const links = await prisma.documentLink.findMany({
    where: { targetId: docId },
    select: { sourceId: true },
    take: 100,
  });
  const sourceIds = links.map((link) => link.sourceId);
  if (sourceIds.length === 0) return [];

  const rows = await prisma.document.findMany({
    where: {
      id: { in: sourceIds },
      inbox: false,
      docKind: { not: "index" },
      ...docVisibleWhere(vis),
    },
    orderBy: { updatedAt: "desc" },
    take,
    select: { id: true, title: true, summary: true, updatedAt: true },
  });

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    excerpt: row.summary ?? "",
    updatedAt: row.updatedAt.getTime(),
  }));
}
