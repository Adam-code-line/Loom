import type { Prisma } from "@prisma/client";

import { parseStringArray } from "@/lib/db-mappers";
import { mergedDocWhere, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { documentTopicTags } from "@/lib/wiki/topics";

import {
  effectiveSources,
  findDuplicateTopicTarget,
  type DuplicateTopicTarget,
  type TopicCandidate,
} from "./topic-duplication";

/**
 * 主题页候选取数（IO 薄层）：把 `Document` 行折成 `TopicCandidate`。
 *
 * 领域口径全在 `topic-duplication.ts`（纯函数），这里只做「查库 + 字段映射」，
 * 供三处调用：`precompute` 的覆盖判定、`review` 的签收闸、`PATCH` 的草稿转正闸。
 * 待签收提案不是文档行，由 Agent 层自行查询并按同一 `TopicCandidate` 形状传入
 * （`lib/wiki` 不 import Agent，守住单向依赖）。
 */

/** 取候选需要的列（关系表双写后 JSON 仍是权威顺序，直接用即可）。 */
const TOPIC_CANDIDATE_SELECT = {
  id: true,
  title: true,
  docKind: true,
  inbox: true,
  sourceDocIds: true,
  content: true,
  tags: true,
} as const;

export interface TopicCandidateRow {
  id: string;
  title: string;
  docKind: string;
  inbox: boolean;
  sourceDocIds: string;
  content: string;
  tags: string;
}

/** DB 最小接口：`prisma` 与事务客户端都满足。 */
export interface TopicDb {
  document: {
    findMany(args: {
      where: Record<string, unknown>;
      select: typeof TOPIC_CANDIDATE_SELECT;
      orderBy?: { updatedAt: "asc" | "desc" };
      take?: number;
    }): Promise<TopicCandidateRow[]>;
  };
}

/** 行 → 候选（纯函数；草稿标 `draft`，正式页标 `page`）。 */
export function rowsToTopicCandidates(rows: readonly TopicCandidateRow[]): TopicCandidate[] {
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    kind: row.inbox ? "draft" : "page",
    sources: effectiveSources({
      sourceDocIds: parseStringArray(row.sourceDocIds),
      content: row.content,
    }),
    tags: documentTopicTags({ tags: row.tags }),
  }));
}

/**
 * 取 owner 的全部主题页（含草稿）作为覆盖判定候选。
 *
 * 少量取数：主题页是编译产物，个人库规模在几百篇内；一次全取换掉多次按标签筛选，
 * 素材生成与判据用的是同一批数字。
 */
export async function loadTopicCandidates(
  db: TopicDb,
  ownerId: string,
  options?: { inbox?: boolean },
): Promise<TopicCandidate[]> {
  const rows = await db.document.findMany({
    where: {
      ownerId,
      docKind: TOPIC_DOC_KIND,
      // 被并页（重定向）不是候选：它已经不代表一份独立知识（合并方案 §4.5）。
      ...mergedDocWhere(),
      ...(options?.inbox === undefined ? {} : { inbox: options.inbox }),
    },
    orderBy: { updatedAt: "desc" },
    select: TOPIC_CANDIDATE_SELECT,
  });
  return rowsToTopicCandidates(rows);
}

/**
 * 新建 / 转正主题页前的重复查询（IO 薄层）。
 *
 * 只查正式主题页（`inbox=false`）：草稿与提案还没落库，不构成 409 冲突，
 * 它们在编译素材里以 `pending` 提示出现。排除自身（转正时）。
 */
export async function findDuplicateTopicTargetInDb(
  db: TopicDb,
  ownerId: string,
  input: { title: string; sources: readonly string[]; excludeDocId?: string },
): Promise<DuplicateTopicTarget | null> {
  const candidates = await loadTopicCandidates(db, ownerId, { inbox: false });
  const filtered = input.excludeDocId
    ? candidates.filter((candidate) => candidate.id !== input.excludeDocId)
    : candidates;
  return findDuplicateTopicTarget({ title: input.title, sources: input.sources }, filtered);
}

/** 409 的冲突载荷（API / 前端共用形状；`inbox` 兼容既有标题冲突的返回）。 */
export interface TopicConflictPayload {
  docId: string;
  title: string;
  inbox: boolean;
  similarity: { jaccard: number; overlap: number; containment: number; titleScore: number };
  matchedBy: "source" | "title";
}

export function toTopicConflictPayload(target: DuplicateTopicTarget): TopicConflictPayload {
  return {
    docId: target.docId,
    title: target.title,
    inbox: false,
    similarity: {
      jaccard: target.jaccard,
      overlap: target.overlap,
      containment: target.containment,
      titleScore: target.titleScore,
    },
    matchedBy: target.matchedBy,
  };
}

/** 人话文案（三处 409 共用，避免各写一句不一致的提示）。 */
export function describeTopicConflict(target: DuplicateTopicTarget): string {
  if (target.matchedBy === "source") {
    return (
      `已存在同源主题页《${target.title}》：来源重合 ${target.overlap} 篇` +
      `（Jaccard ${target.jaccard.toFixed(2)}）。请「并入该页」，或确认仍然新建。`
    );
  }
  return (
    `已存在近似标题的主题页《${target.title}》（标题相似 ${target.titleScore.toFixed(2)}）。` +
    "请「并入该页」，或确认仍然新建。"
  );
}

/** 供事务内复检使用的类型别名（与 `Prisma.TransactionClient` 对齐）。 */
export type TopicTx = Pick<Prisma.TransactionClient, "document">;
