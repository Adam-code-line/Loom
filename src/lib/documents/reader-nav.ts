/**
 * 阅读左栏的导航数据。
 *
 * 主路径是 `loadReaderTree`（统一索引树 → 阅读投影，见 ./reader-tree）；
 * 这里保留：
 * - 普通文档的同目录回退（未归入主题 / 库里还没有主题 / 共享文档）；
 * - ReaderNav 扁平结构（列表 + 上一篇/下一篇 + 反链）。
 *
 * 纯函数与取数分开：`withNeighbors` 可被测试直接喂普通对象验证。
 */

import { prisma } from "@/lib/db";
import { loadWikiIndexTree } from "@/lib/wiki/load-index-tree";

import { buildReaderTree, type ReaderTree } from "./reader-tree";

export interface ReaderNavItem {
  id: string;
  title: string;
  updatedAt: number;
}

export interface ReaderNav {
  /** 当前文档所在的同目录分组（普通文档回退）。 */
  group?: { key: string; name: string };
  /** 同组文档，按更新时间倒序；包含当前文档。 */
  items: ReaderNavItem[];
  /** 组内上一篇 / 下一篇（按 items 顺序）。 */
  prev?: ReaderNavItem;
  next?: ReaderNavItem;
  /** 链入本文的文档（关系 Tab 直接列出，正文底部仍保留完整反链区）。 */
  backlinks?: ReaderNavItem[];
}

/** 在当前文档处切开同组列表，得到上一篇 / 下一篇。 */
export function withNeighbors(
  items: ReaderNavItem[],
  currentId: string,
): Pick<ReaderNav, "items" | "prev" | "next"> {
  const index = items.findIndex((item) => item.id === currentId);
  return {
    items,
    prev: index > 0 ? items[index - 1] : undefined,
    next: index >= 0 && index < items.length - 1 ? items[index + 1] : undefined,
  };
}

/**
 * 普通文档的同空间导航：同目录（folderId 相同）文档。
 *
 * 只取标题与更新时间，限定条数；调用方必须保证 ownerId 是文档主人，
 * 避免把他人库里的文档标题带给「与我共享」的接收者。
 */
export async function loadFolderReaderNav(
  ownerId: string,
  docId: string,
  folderId: string | null,
): Promise<ReaderNav> {
  const [folder, rows] = await Promise.all([
    folderId
      ? prisma.folder.findFirst({
          where: { id: folderId, ownerId },
          select: { name: true },
        })
      : Promise.resolve(null),
    prisma.document.findMany({
      where: { ownerId, inbox: false, folderId },
      orderBy: { updatedAt: "desc" },
      take: 40,
      select: { id: true, title: true, updatedAt: true },
    }),
  ]);

  const items = rows.map((row) => ({
    id: row.id,
    title: row.title,
    updatedAt: row.updatedAt.getTime(),
  }));

  return {
    group: {
      key: folderId ?? "unfiled",
      name: folder?.name ?? "无文件夹",
    },
    ...withNeighbors(items, docId),
  };
}

/* ------------------------------ 阅读知识树 ------------------------------ */

/**
 * 阅读知识树取数：主题页 / 普通文档 / 索引页共用。
 *
 * 树本身由 `loadWikiIndexTree` 组装：索引 / 主题 / 来源文档与 Wiki 首页、
 * 全局索引快照完全同源；这里只额外查询当前文档（可能是未归入主题的普通文档，
 * 不在树里），供投影判断「未归档」与当前路径。
 *
 * 找不到当前文档时返回 null，由页面回退到目录导航。
 */
export async function loadReaderTree(
  ownerId: string,
  docId: string,
): Promise<ReaderTree | null> {
  const current = await prisma.document.findFirst({
    where: { id: docId, ownerId },
    select: { id: true, docKind: true, inbox: true },
  });
  if (!current) return null;

  const navigation = await loadWikiIndexTree(ownerId, { currentDocId: docId });
  return buildReaderTree(navigation, current);
}
