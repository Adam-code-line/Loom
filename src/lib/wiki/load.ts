import { prisma } from "@/lib/db";

import { buildTopicIndex, type TopicDocInput, type TopicIndex, type TopicPageInput } from "./topics";

/**
 * 主题数据的取数入口（Wiki 首页与图谱 API 共用）。
 *
 * 方案 §4.10 要求两个入口用同一份派生输出，避免"Wiki 首页说 5 篇、
 * 图谱说 6 篇"的口径漂移。这里只做取数与字段归一，派生仍归 `topics.ts`。
 */

export interface TopicIndexBundle {
  index: TopicIndex;
  /** 正式普通文档（不含主题页与索引页）。 */
  docs: TopicDocInput[];
  /** 全部主题页（含 inbox 草稿），带正文用于导语回退。 */
  syntheses: TopicPageInput[];
  /** 正式索引页。 */
  indexes: TopicDocInput[];
  /** 主题页之间的 resolved 双链（方向 source→target）。 */
  topicLinks: Array<{ sourceId: string; targetId: string }>;
}

const SYNTHESIS_SELECT = {
  id: true,
  title: true,
  summary: true,
  content: true,
  docKind: true,
  inbox: true,
  folderId: true,
  pinned: true,
  tags: true,
  aiTags: true,
  sourceDocIds: true,
  updatedAt: true,
} as const;

const DOC_SELECT = {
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

interface DocRow {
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

function toInput(row: DocRow): TopicDocInput {
  return { ...row, updatedAt: row.updatedAt.getTime() };
}

export async function loadTopicIndex(ownerId: string): Promise<TopicIndexBundle> {
  const [synthesisRows, docRows, indexRows, folderRows] = await Promise.all([
    prisma.document.findMany({
      where: { ownerId, docKind: "synthesis" },
      orderBy: { updatedAt: "desc" },
      take: 500,
      select: SYNTHESIS_SELECT,
    }),
    prisma.document.findMany({
      where: { ownerId, inbox: false, docKind: { notIn: ["synthesis", "index"] } },
      orderBy: { updatedAt: "desc" },
      take: 1000,
      select: DOC_SELECT,
    }),
    prisma.document.findMany({
      where: { ownerId, inbox: false, docKind: "index" },
      orderBy: { updatedAt: "desc" },
      take: 200,
      select: DOC_SELECT,
    }),
    prisma.folder.findMany({
      where: { ownerId },
      orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, parentId: true },
    }),
  ]);

  const synthesisIds = synthesisRows.map((row) => row.id);
  const explicitLinks =
    synthesisIds.length > 0
      ? await prisma.documentLink.findMany({
          where: {
            resolved: true,
            sourceId: { in: synthesisIds },
            targetId: { in: synthesisIds },
          },
          select: { sourceId: true, targetId: true },
          take: 2000,
        })
      : [];

  const docs = docRows.map(toInput);
  const syntheses = synthesisRows.map((row) => ({
    ...row,
    updatedAt: row.updatedAt.getTime(),
  }));
  const indexes = indexRows.map(toInput);
  const topicLinks = explicitLinks
    .filter((link): link is { sourceId: string; targetId: string } => link.targetId !== null)
    .map((link) => ({ sourceId: link.sourceId, targetId: link.targetId }));

  const index = buildTopicIndex({
    docs,
    syntheses,
    indexes,
    folders: folderRows,
    existingDocIds: new Set([
      ...synthesisIds,
      ...docRows.map((row) => row.id),
      ...indexRows.map((row) => row.id),
    ]),
    explicitLinks: topicLinks,
  });

  return { index, docs, syntheses, indexes, topicLinks };
}
