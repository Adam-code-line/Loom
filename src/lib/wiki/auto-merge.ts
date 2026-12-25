import { prisma } from "@/lib/db";
import { parseStringArray } from "@/lib/db-mappers";
import { formalDocWhere, mergedDocWhere, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { logEvent } from "@/lib/observability";
import { getAgentPrefs } from "@/lib/preferences/server";

import { appendSourceDocIds } from "./sources";
import { documentTopicTags } from "./topics";

/**
 * 确定性自动并入（主题页编译一致性方案的机制修正）。
 *
 * 只做一件事：文档标签**唯一命中**一个主题页（交集最多且没有并列）时，
 * 直接把 docId 追加进该主题页的 `sourceDocIds`。不改正文、不调模型、不产提案。
 *
 * 为什么不做成第二套归属口径：
 *   - 候选与排序完全复用 `computePendingMerge` 的规则（交集数 → 置顶 →
 *     更新时间 → id），只是把「并列」排除掉——并列本身就是不确定，交给
 *     `wiki_compile` 的模型判断，避免把文档塞错主题。
 *   - 已声明的来源、草稿主题、派生内容都不参与，与主题页派生层同口径。
 *
 * 纯函数 `pickDeterministicMerges` 供 verify 直测；DB 侧只负责取数与写回。
 */

export interface AutoMergeDocRef {
  id: string;
  tags: string | readonly string[];
}

export interface AutoMergeTopicRef {
  id: string;
  /** 主题标签（已归一、去伪标签）。 */
  tags: string[];
  pinned: boolean;
  updatedAt: number;
  /** 已声明的来源（已声明的文档不再进待并入）。 */
  sourceDocIds: readonly string[];
}

export interface AutoMergeAssignment {
  docId: string;
  topicId: string;
}

/**
 * 挑出「唯一主主题」的待并入文档。
 *
 * 唯一 = 交集数严格大于第二名；并列（常见于两个主题共享同一个泛标签）
 * 一律不并入，留给编译任务判断，避免自动归错。
 */
export function pickDeterministicMerges(input: {
  docs: readonly AutoMergeDocRef[];
  topics: readonly AutoMergeTopicRef[];
}): AutoMergeAssignment[] {
  const strongCovered = new Set<string>();
  for (const topic of input.topics) {
    for (const id of topic.sourceDocIds) {
      if (id) strongCovered.add(id);
    }
  }

  const topicsByTag = new Map<string, AutoMergeTopicRef[]>();
  for (const topic of input.topics) {
    for (const tag of topic.tags) {
      const list = topicsByTag.get(tag) ?? [];
      list.push(topic);
      topicsByTag.set(tag, list);
    }
  }

  const out: AutoMergeAssignment[] = [];
  for (const doc of input.docs) {
    if (strongCovered.has(doc.id)) continue;
    const docTags = documentTopicTags(doc);
    if (docTags.length === 0) continue;

    const hits = new Map<string, { topic: AutoMergeTopicRef; shared: number }>();
    for (const tag of docTags) {
      for (const topic of topicsByTag.get(tag) ?? []) {
        const hit = hits.get(topic.id);
        if (hit) hit.shared += 1;
        else hits.set(topic.id, { topic, shared: 1 });
      }
    }
    if (hits.size === 0) continue;

    const ranked = [...hits.values()].sort(
      (a, b) =>
        b.shared - a.shared ||
        Number(b.topic.pinned) - Number(a.topic.pinned) ||
        b.topic.updatedAt - a.topic.updatedAt ||
        a.topic.id.localeCompare(b.topic.id),
    );
    // 并列第一：不自动并入（交给编译任务判断）。
    if (ranked.length > 1 && ranked[0].shared === ranked[1].shared) continue;
    out.push({ docId: doc.id, topicId: ranked[0].topic.id });
  }
  return out;
}

/**
 * 对一个 owner 执行确定性并入（自动化档位必须是「自动整理」）。
 *
 * 取数收窄：只拉与任一主题标签相交的正式文档，不做全库扫描。
 * 返回本次真正追加的来源数；0 表示没有需要并入的文档。
 */
export async function autoMergeOwner(ownerId: string): Promise<number> {
  const prefs = await getAgentPrefs(ownerId);
  if (prefs.autoCompile !== "propose") return 0;

  const topicRows = await prisma.document.findMany({
    where: { ownerId, docKind: TOPIC_DOC_KIND, inbox: false, ...mergedDocWhere() },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      tags: true,
      sourceDocIds: true,
      pinned: true,
      updatedAt: true,
    },
  });
  if (topicRows.length === 0) return 0;

  const allTags = new Set<string>();
  for (const row of topicRows) {
    for (const tag of documentTopicTags(row)) allTags.add(tag);
  }
  if (allTags.size === 0) return 0;

  const docRows = await prisma.document.findMany({
    where: {
      AND: [
        { ownerId },
        formalDocWhere(),
        {
          OR: [...allTags].map((tag) => ({ tags: { contains: `"${tag}"` } })),
        },
      ],
    },
    select: { id: true, tags: true },
  });
  if (docRows.length === 0) return 0;

  const assignments = pickDeterministicMerges({
    docs: docRows,
    topics: topicRows.map((row) => ({
      id: row.id,
      tags: documentTopicTags(row),
      pinned: row.pinned,
      updatedAt: row.updatedAt.getTime(),
      sourceDocIds: parseStringArray(row.sourceDocIds),
    })),
  });
  if (assignments.length === 0) return 0;

  const byTopic = new Map<string, string[]>();
  for (const assignment of assignments) {
    const list = byTopic.get(assignment.topicId) ?? [];
    list.push(assignment.docId);
    byTopic.set(assignment.topicId, list);
  }

  let merged = 0;
  for (const [topicId, docIds] of byTopic) {
    const result = await appendSourceDocIds(ownerId, topicId, docIds);
    merged += result.added;
    // 逐篇留痕（主流程审查 M11）：撤销与对账要知道「哪篇进了哪个主题」。
    for (const docId of result.addedIds) {
      logEvent("wiki.merge.auto", { reason: "sweep", docId, topicId, added: 1 });
    }
  }
  return merged;
}

/**
 * 每日兜底：对全部有正式主题页的 owner 跑一遍确定性并入。
 *
 * 覆盖「先有文档、后建主题页」以及「编译失败后不再有写事件」的存量。
 * 只做确定性动作，不在这里入队 LLM 编译（那会变成每天烧 token 的定时任务）。
 */
export async function autoMergeAllOwners(): Promise<{ owners: number; merged: number }> {
  const rows = await prisma.document.findMany({
    where: { docKind: TOPIC_DOC_KIND, inbox: false, ...mergedDocWhere() },
    select: { ownerId: true },
    distinct: ["ownerId"],
  });
  let merged = 0;
  for (const row of rows) {
    try {
      merged += await autoMergeOwner(row.ownerId);
    } catch (e) {
      logEvent("wiki.merge.auto", {
        ownerId: row.ownerId,
        outcome: "error",
        message: e instanceof Error ? e.message.slice(0, 200) : String(e),
      });
    }
  }
  return { owners: rows.length, merged };
}
