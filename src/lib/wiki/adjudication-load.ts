/**
 * 待裁决队列的取数（F2）：只读可见文档 + 只过滤本人已裁决记录。
 *
 * 三条硬规矩：
 *   1. 检测结果不落库——疑似矛盾复用 `findConflictSuspects`，待确认解析
 *      `## 待确认` / 正文标记，每次读时重算；`WikiAdjudication` 只存去重 key。
 *   2. 权限走 `docVisibleWhere`——只汇总当前用户可见的文档；没有编辑权的
 *      文档仍可记录裁决，但不能让 AI 起草修改提案（`draftable=false`）。
 *   3. 上限诚实暴露——`scanTruncated` 表示扫描不完整、`total` 只是下界；
 *      `truncated` 表示页面只展示前 `ADJUDICATION_ITEM_LIMIT` 条。
 */

import { prisma } from "@/lib/db";
import { parseStringArray } from "@/lib/db-mappers";
import { docVisibleWhere, loadVisibility, type Visibility } from "@/lib/documents/access";
import {
  briefDocWhere,
  INDEX_DOC_KIND,
  publishedDocWhere,
  TOPIC_DOC_KIND,
} from "@/lib/documents/taxonomy";

import {
  clampExcerpt,
  conflictAdjudicationKey,
  parseConflictMarkers,
  parsePendingNotes,
  type AdjudicationItem,
  type AdjudicationTopicRef,
  type LoadedAdjudicationItem,
} from "./adjudication";
import { findConflictSuspects, MAX_RELATION_DOCS, type LintDocInput } from "./lint";

export const ADJUDICATION_SCAN_CAP = MAX_RELATION_DOCS;
export const ADJUDICATION_ITEM_LIMIT = 100;
const ADJUDICATION_CANDIDATE_CAP = 500;
const TOPIC_REF_CAP = 500;

export interface AdjudicationBundle {
  items: LoadedAdjudicationItem[];
  /** 过滤已裁决后的待裁决总数（扫描完整时是精确值，否则是下界）。 */
  total: number;
  /** 页面只列出前 N 条（total > items.length）。 */
  truncated: boolean;
  /** 文档扫描或候选集触顶，total 只是下界（UI 必须写「至少」）。 */
  scanTruncated: boolean;
  /** 主题页归属映射触顶（仅影响展示的所属主题，不影响条目数）。 */
  topicsTruncated: boolean;
  scannedDocs: number;
}

const SCAN_SELECT = {
  id: true,
  title: true,
  content: true,
  tags: true,
  sourceDocIds: true,
  docKind: true,
  updatedAt: true,
} as const;

type ScanRow = {
  id: string;
  title: string;
  content: string;
  tags: string;
  sourceDocIds: string;
  docKind: string;
  updatedAt: Date;
};

interface TopicRow {
  id: string;
  title: string;
  sourceDocIds: string;
}

function topicsForDocs(
  docIds: readonly string[],
  topicRows: readonly TopicRow[],
): AdjudicationTopicRef[] {
  const wanted = new Set(docIds);
  const out: AdjudicationTopicRef[] = [];
  for (const topic of topicRows) {
    const sourceIds = parseStringArray(topic.sourceDocIds);
    if (wanted.has(topic.id) || sourceIds.some((id) => wanted.has(id))) {
      out.push({ id: topic.id, title: topic.title });
    }
  }
  return out;
}

async function loadDecidedKeys(
  ownerId: string,
  keys: readonly string[],
): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await prisma.wikiAdjudication.findMany({
    where: { ownerId, key: { in: [...keys] } },
    select: { key: true },
  });
  return new Set(rows.map((row) => row.key));
}

export async function loadAdjudications(
  ownerId: string,
  opts?: { visibility?: Visibility; itemLimit?: number },
): Promise<AdjudicationBundle> {
  const visibility = opts?.visibility ?? (await loadVisibility(ownerId));
  const itemLimit = opts?.itemLimit ?? ADJUDICATION_ITEM_LIMIT;

  const [rawDocs, rawTopics] = await Promise.all([
    prisma.document.findMany({
      where: {
        AND: [
          docVisibleWhere(visibility, "view"),
          publishedDocWhere(),
          { docKind: { not: INDEX_DOC_KIND } },
          { NOT: briefDocWhere() },
        ],
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: ADJUDICATION_SCAN_CAP + 1,
      select: SCAN_SELECT,
    }),
    prisma.document.findMany({
      where: {
        AND: [
          docVisibleWhere(visibility, "view"),
          publishedDocWhere(),
          { docKind: TOPIC_DOC_KIND },
        ],
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: TOPIC_REF_CAP + 1,
      select: { id: true, title: true, sourceDocIds: true },
    }),
  ]);

  const docsTruncated = rawDocs.length > ADJUDICATION_SCAN_CAP;
  const topicsTruncated = rawTopics.length > TOPIC_REF_CAP;
  const scannedRows: ScanRow[] = rawDocs.slice(0, ADJUDICATION_SCAN_CAP);
  const topicRows: TopicRow[] = rawTopics.slice(0, TOPIC_REF_CAP);
  // 检测时按 id 稳定排序：矛盾两侧的 A/B 归属不随 updatedAt 波动。
  const stableRows = [...scannedRows].sort((a, b) => a.id.localeCompare(b.id));

  const lintInputs: LintDocInput[] = stableRows.map((row) => ({
    id: row.id,
    title: row.title,
    ownerId,
    inbox: false,
    docKind: row.docKind,
    tags: parseStringArray(row.tags),
    sourceMessageIds: [],
    shared: false,
    semanticsStatus: "",
    semanticsHash: "",
    content: row.content,
    sourceDocIds: parseStringArray(row.sourceDocIds),
  }));

  const candidateMap = new Map<string, AdjudicationItem>();
  const add = (item: AdjudicationItem): void => {
    if (!candidateMap.has(item.key)) candidateMap.set(item.key, item);
  };

  for (const suspect of findConflictSuspects(lintInputs)) {
    add({
      key: conflictAdjudicationKey(
        suspect.aId,
        suspect.aExcerpt,
        suspect.bId,
        suspect.bExcerpt,
      ),
      kind: "conflict",
      detail: suspect.detail,
      claims: [
        {
          docId: suspect.aId,
          docTitle: suspect.aTitle,
          excerpt: clampExcerpt(suspect.aExcerpt),
        },
        {
          docId: suspect.bId,
          docTitle: suspect.bTitle,
          excerpt: clampExcerpt(suspect.bExcerpt),
        },
      ],
      topics: topicsForDocs([suspect.aId, suspect.bId], topicRows),
    });
  }

  for (const row of stableRows) {
    for (const note of parsePendingNotes(row.id, row.content)) {
      add({
        key: note.key,
        kind: "pending",
        detail: "来自「## 待确认」小节",
        claims: [{ docId: row.id, docTitle: row.title, excerpt: note.excerpt }],
        topics: topicsForDocs([row.id], topicRows),
      });
    }
    for (const marker of parseConflictMarkers(row.id, row.content)) {
      add({
        key: marker.key,
        kind: "marker",
        detail: marker.detail,
        claims: [{ docId: row.id, docTitle: row.title, excerpt: marker.excerpt }],
        topics: topicsForDocs([row.id], topicRows),
      });
    }
  }

  const allCandidates = [...candidateMap.values()];
  const candidateTruncated = allCandidates.length > ADJUDICATION_CANDIDATE_CAP;
  const bounded = allCandidates.slice(0, ADJUDICATION_CANDIDATE_CAP);
  const decided = await loadDecidedKeys(
    ownerId,
    bounded.map((item) => item.key),
  );
  const pending = bounded.filter((item) => !decided.has(item.key));
  const total = pending.length;
  const shown = pending.slice(0, itemLimit);

  const editableIds = new Set<string>();
  const affected = new Set<string>();
  for (const item of shown) {
    for (const claim of item.claims) affected.add(claim.docId);
    for (const topic of item.topics) affected.add(topic.id);
  }
  if (affected.size > 0) {
    const rows = await prisma.document.findMany({
      where: {
        AND: [
          { id: { in: [...affected] } },
          docVisibleWhere(visibility, "edit"),
        ],
      },
      select: { id: true },
    });
    for (const row of rows) editableIds.add(row.id);
  }

  const items: LoadedAdjudicationItem[] = shown.map((item) => {
    const ids: string[] = [];
    for (const claim of item.claims) {
      if (!ids.includes(claim.docId)) ids.push(claim.docId);
    }
    for (const topic of item.topics) {
      if (!ids.includes(topic.id)) ids.push(topic.id);
    }
    const editableDocIds = ids.filter((id) => editableIds.has(id));
    return { ...item, editableDocIds, draftable: editableDocIds.length > 0 };
  });

  return {
    items,
    total,
    truncated: total > items.length,
    scanTruncated: docsTruncated || candidateTruncated,
    topicsTruncated,
    scannedDocs: stableRows.length,
  };
}

/** 文档页提示带用：只看这篇文档自身的「待确认」与行内标记，不发全库扫描。 */
export async function loadDocPendingAdjudications(
  ownerId: string,
  doc: { id: string; title: string; content: string },
): Promise<AdjudicationItem[]> {
  const candidates: AdjudicationItem[] = [
    ...parsePendingNotes(doc.id, doc.content).map((note) => ({
      key: note.key,
      kind: "pending" as const,
      detail: "来自「## 待确认」小节",
      claims: [{ docId: doc.id, docTitle: doc.title, excerpt: note.excerpt }],
      topics: [],
    })),
    ...parseConflictMarkers(doc.id, doc.content).map((marker) => ({
      key: marker.key,
      kind: "marker" as const,
      detail: marker.detail,
      claims: [{ docId: doc.id, docTitle: doc.title, excerpt: marker.excerpt }],
      topics: [],
    })),
  ];
  if (candidates.length === 0) return [];
  const decided = await loadDecidedKeys(
    ownerId,
    candidates.map((item) => item.key),
  );
  return candidates.filter((item) => !decided.has(item.key));
}
