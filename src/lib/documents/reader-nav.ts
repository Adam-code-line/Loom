/**
 * 阅读左栏的导航数据。
 *
 * 主路径是 `loadReaderTree`（空间 → 主题 → 文档，见 ./reader-tree）；
 * 这里保留：
 * - 普通文档的同目录回退（未归入主题 / 库里还没有主题 / 共享文档）；
 * - ReaderNav 扁平结构（列表 + 上一篇/下一篇 + 反链）。
 *
 * 纯函数与取数分开：`withNeighbors` 可被测试直接喂普通对象验证。
 */

import { prisma } from "@/lib/db";
import { formalDocWhere, isFormalDoc, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { loadExternalSourceDocs } from "@/lib/wiki/sources";
import {
  buildTopicIndex,
  parseStringList,
  type TopicDocInput,
} from "@/lib/wiki/topics";

import { buildReaderTree, type ReaderTree } from "./reader-tree";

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

/* ------------------------------ 阅读知识树 ------------------------------ */

/**
 * 知识树取数：主题页 / 普通文档 / 索引页共用。
 *
 * 只拉树需要的字段，不拉正文；分类仍交给 `buildTopicIndex` 派生，
 * 保证与 Wiki 首页的 `folder:` / `tag:` 分类 key 完全一致。
 * 找不到当前文档时返回 null，由页面回退到目录导航。
 */
const READER_TREE_SELECT = {
  id: true,
  title: true,
  summary: true,
  docKind: true,
  inbox: true,
  folderId: true,
  pinned: true,
  tags: true,
  aiTags: true,
  sourceDocIds: true,
  updatedAt: true,
} as const;

interface ReaderTreeRow {
  id: string;
  title: string;
  summary: string;
  docKind: string;
  inbox: boolean;
  folderId: string | null;
  pinned: boolean;
  tags: string;
  aiTags: string;
  sourceDocIds: string;
  updatedAt: Date;
}

function toTopicDoc(row: ReaderTreeRow): TopicDocInput {
  return { ...row, updatedAt: row.updatedAt.getTime() };
}

export async function loadReaderTree(
  ownerId: string,
  docId: string,
): Promise<ReaderTree | null> {
  const [synthesisRows, folderRows, current] = await Promise.all([
    prisma.document.findMany({
      where: { ownerId, docKind: TOPIC_DOC_KIND, inbox: false },
      orderBy: { updatedAt: "desc" },
      select: READER_TREE_SELECT,
    }),
    prisma.folder.findMany({
      where: { ownerId },
      orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, parentId: true },
    }),
    prisma.document.findFirst({
      where: { id: docId, ownerId },
      select: READER_TREE_SELECT,
    }),
  ]);

  if (!current) return null;

  const published = synthesisRows;

  const sourceIds = new Set<string>();
  for (const row of published) {
    for (const id of parseStringList(row.sourceDocIds)) sourceIds.add(id);
  }

  const sourceRows =
    sourceIds.size > 0
      ? await prisma.document.findMany({
          where: {
            ownerId,
            ...formalDocWhere(),
            id: { in: [...sourceIds] },
          },
          select: READER_TREE_SELECT,
        })
      : [];

  const docs = sourceRows.slice();
  // 主题来源可能包含共享给我的文档：读取端与写入端用同一份可见性口径，
  // 否则来源数会少、主题状态会被误判为 broken。
  const knownIds = new Set([...published.map((row) => row.id), current.id]);
  const externalRows = await loadExternalSourceDocs(ownerId, [...sourceIds], knownIds);
  const externalSources = externalRows.map(toTopicDoc);
  docs.push(...externalRows);
  const isPlainDoc = isFormalDoc({
    inbox: current.inbox,
    docKind: current.docKind,
    title: current.title,
    tags: current.tags,
  });
  if (isPlainDoc && !docs.some((row) => row.id === current.id)) docs.push(current);

  const topicIndex = buildTopicIndex({
    docs: docs.map(toTopicDoc),
    externalSources,
    syntheses: published.map(toTopicDoc),
    indexes: [],
    folders: folderRows,
    existingDocIds: new Set([
      ...published.map((row) => row.id),
      ...docs.map((row) => row.id),
      current.id,
    ]),
  });

  return buildReaderTree({
    topics: topicIndex.topics,
    categories: topicIndex.categories,
    docs: docs.map(toTopicDoc),
    currentDocId: docId,
    currentDocKind: current.docKind,
  });
}
