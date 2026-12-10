/**
 * 阅读左栏的导航数据（docs/知识区三视图统一方案.md §五）。
 *
 * 阅读镜头需要三件事：目录（客户端从正文派生）、同空间文档、关系。
 * 这里只负责「同空间」的取数与派生：
 * - Wiki 文章按主题分类归组（复用 TopicIndex，口径与知识库一致）；
 * - 普通文档按目录归组，用轻量查询，不为每篇文档加载完整 TopicIndex。
 *
 * 纯函数与取数分开：`withNeighbors` 可被测试直接喂普通对象验证。
 */

import { prisma } from "@/lib/db";
import type { TopicCard, TopicCategory } from "@/lib/wiki/topics";

export interface ReaderNavItem {
  id: string;
  title: string;
  updatedAt: number;
}

export interface ReaderNav {
  /** 当前文档所在的「同空间」分组（空间分类 / 文档目录）。 */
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
 * Wiki 文章的同空间导航：同分类主题页，按更新时间倒序。
 *
 * 分类名与空间名都来自 TopicIndex——阅读页不另造一套分组口径。
 */
export function buildWikiReaderNav(
  topics: TopicCard[],
  categories: TopicCategory[],
  currentId: string,
): ReaderNav {
  const current = topics.find((topic) => topic.id === currentId);
  if (!current) return { items: [] };

  const category = categories.find((item) => item.key === current.categoryKey);
  const items = topics
    .filter((topic) => topic.categoryKey === current.categoryKey)
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    .map((topic) => ({
      id: topic.id,
      title: topic.title,
      updatedAt: topic.updatedAt,
    }));

  return {
    group: {
      key: current.categoryKey,
      name: category?.name ?? current.categoryName,
    },
    ...withNeighbors(items, currentId),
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
      name: folder?.name ?? "未归档",
    },
    ...withNeighbors(items, docId),
  };
}
