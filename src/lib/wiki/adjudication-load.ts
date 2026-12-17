/**
 * 待裁决的取数（F2；2026-12-17 按方案 A 简化）：只读可见文档 + 只过滤本人已裁决记录。
 *
 * 四条硬规矩：
 *   1. 来源只有显式未决——「## 待确认」小节与正文行内 ⚠ 标记；疑似矛盾留在体检报告，
 *      不进入队列。每次读时重算，不落检测数据；`WikiAdjudication` 只存去重 key。
 *   2. 一篇文档聚合成一组：未决条目全部带出，展示只取前几条；整篇一次记录全部条目。
 *   3. 权限走 `docVisibleWhere`——只汇总当前用户可见的文档；没有编辑权的文档仍可记录裁决，
 *      但不能让 AI 起草修改提案（`editable=false`）。
 *   4. 上限诚实暴露——最近 / 更早两段各最多扫 ADJUDICATION_SCAN_CAP 篇；
 *      `scanTruncated` 表示扫描不完整、`total` 只是下界，`truncated` 表示只列出前若干篇。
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
  ADJUDICATION_RECENT_DAYS,
  parseConflictMarkers,
  parsePendingNotes,
  type AdjudicationEntry,
  type AdjudicationTopicRef,
  type LoadedAdjudicationDoc,
} from "./adjudication";
import { MAX_RELATION_DOCS } from "./lint";

/** 最近 / 更早两段各自最多扫描的文档数。 */
export const ADJUDICATION_SCAN_CAP = MAX_RELATION_DOCS;
/** 页面最多列出的文档数（一篇一组）；处理完刷新补上其余。 */
export const ADJUDICATION_DOC_LIMIT = 60;
const TOPIC_REF_CAP = 500;
const DECIDED_KEY_CHUNK = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface AdjudicationBundle {
  items: LoadedAdjudicationDoc[];
  /** 过滤已裁决后的待确认文档总数（扫描完整时是精确值，否则是下界）。 */
  total: number;
  /** 页面只列出前 ADJUDICATION_DOC_LIMIT 篇（total > items.length）。 */
  truncated: boolean;
  /** 最近或更早一侧的文档扫描触顶，total 只是下界。 */
  scanTruncated: boolean;
  /** 主题页归属映射触顶（仅影响展示的所属主题，不影响文档数）。 */
  topicsTruncated: boolean;
}

const SCAN_SELECT = {
  id: true,
  title: true,
  content: true,
} as const;

type ScanRow = {
  id: string;
  title: string;
  content: string;
};

interface TopicRow {
  id: string;
  title: string;
  sourceDocIds: string;
}

interface CandidateDoc {
  row: ScanRow;
  older: boolean;
  entries: AdjudicationEntry[];
}

function entriesForDoc(doc: { id: string; content: string }): AdjudicationEntry[] {
  return [
    ...parsePendingNotes(doc.id, doc.content).map((note) => ({
      key: note.key,
      kind: "pending" as const,
      excerpt: note.excerpt,
      detail: "来自「## 待确认」小节",
    })),
    ...parseConflictMarkers(doc.id, doc.content).map((marker) => ({
      key: marker.key,
      kind: "marker" as const,
      excerpt: marker.excerpt,
      detail: marker.detail,
    })),
  ];
}

function buildTopicsByDoc(topicRows: readonly TopicRow[]): Map<string, AdjudicationTopicRef[]> {
  const map = new Map<string, AdjudicationTopicRef[]>();
  const add = (docId: string, ref: AdjudicationTopicRef): void => {
    const list = map.get(docId);
    if (!list) {
      map.set(docId, [ref]);
      return;
    }
    if (!list.some((item) => item.id === ref.id)) list.push(ref);
  };
  for (const topic of topicRows) {
    const ref = { id: topic.id, title: topic.title };
    add(topic.id, ref);
    for (const sourceId of parseStringArray(topic.sourceDocIds)) add(sourceId, ref);
  }
  return map;
}

async function loadDecidedKeys(
  ownerId: string,
  keys: readonly string[],
): Promise<Set<string>> {
  const decided = new Set<string>();
  for (let i = 0; i < keys.length; i += DECIDED_KEY_CHUNK) {
    const chunk = keys.slice(i, i + DECIDED_KEY_CHUNK);
    const rows = await prisma.wikiAdjudication.findMany({
      where: { ownerId, key: { in: chunk } },
      select: { key: true },
    });
    for (const row of rows) decided.add(row.key);
  }
  return decided;
}

export async function loadAdjudications(
  ownerId: string,
  opts?: { visibility?: Visibility; docLimit?: number; now?: number },
): Promise<AdjudicationBundle> {
  const visibility = opts?.visibility ?? (await loadVisibility(ownerId));
  const docLimit = opts?.docLimit ?? ADJUDICATION_DOC_LIMIT;
  const now = opts?.now ?? Date.now();
  const cutoff = new Date(now - ADJUDICATION_RECENT_DAYS * DAY_MS);

  const [recentRows, olderRows, rawTopics] = await Promise.all([
    prisma.document.findMany({
      where: {
        AND: [
          docVisibleWhere(visibility, "view"),
          publishedDocWhere(),
          { docKind: { not: INDEX_DOC_KIND } },
          { NOT: briefDocWhere() },
          { updatedAt: { gte: cutoff } },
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
          { docKind: { not: INDEX_DOC_KIND } },
          { NOT: briefDocWhere() },
          { updatedAt: { lt: cutoff } },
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

  const docsTruncated =
    recentRows.length > ADJUDICATION_SCAN_CAP || olderRows.length > ADJUDICATION_SCAN_CAP;
  const topicsTruncated = rawTopics.length > TOPIC_REF_CAP;
  const recent = recentRows.slice(0, ADJUDICATION_SCAN_CAP);
  const older = olderRows.slice(0, ADJUDICATION_SCAN_CAP);
  const topicRows: TopicRow[] = rawTopics.slice(0, TOPIC_REF_CAP);

  const candidates: CandidateDoc[] = [];
  for (const [rows, isOlder] of [
    [recent, false],
    [older, true],
  ] as const) {
    for (const row of rows) {
      const entries = entriesForDoc(row);
      if (entries.length > 0) candidates.push({ row, older: isOlder, entries });
    }
  }

  const allKeys = candidates.flatMap((candidate) =>
    candidate.entries.map((entry) => entry.key),
  );
  const decided = await loadDecidedKeys(ownerId, allKeys);
  const unresolved = candidates
    .map((candidate) => ({
      ...candidate,
      entries: candidate.entries.filter((entry) => !decided.has(entry.key)),
    }))
    .filter((candidate) => candidate.entries.length > 0);

  const total = unresolved.length;
  const shown = unresolved.slice(0, docLimit);

  const editable = new Set<string>();
  if (shown.length > 0) {
    const rows = await prisma.document.findMany({
      where: {
        AND: [
          { id: { in: shown.map((candidate) => candidate.row.id) } },
          docVisibleWhere(visibility, "edit"),
        ],
      },
      select: { id: true },
    });
    for (const row of rows) editable.add(row.id);
  }

  const topicsByDoc = buildTopicsByDoc(topicRows);
  const items: LoadedAdjudicationDoc[] = shown.map(({ row, older: isOlder, entries }) => ({
    docId: row.id,
    docTitle: row.title,
    entries,
    topics: topicsByDoc.get(row.id) ?? [],
    editable: editable.has(row.id),
    older: isOlder,
  }));

  return {
    items,
    total,
    truncated: total > items.length,
    scanTruncated: docsTruncated,
    topicsTruncated,
  };
}

/** 文档页提示条用：只看这篇文档自身的「待确认」与行内标记，不发全库扫描。 */
export async function loadDocPendingAdjudications(
  ownerId: string,
  doc: { id: string; title: string; content: string },
): Promise<AdjudicationEntry[]> {
  const entries = entriesForDoc(doc);
  if (entries.length === 0) return [];
  const decided = await loadDecidedKeys(
    ownerId,
    entries.map((entry) => entry.key),
  );
  return entries.filter((entry) => !decided.has(entry.key));
}
