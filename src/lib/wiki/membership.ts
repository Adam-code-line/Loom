import { prisma } from "@/lib/db";
import { parseStringArray } from "@/lib/db-mappers";
import { logEvent } from "@/lib/observability";
import { documentTopicTags, normalizeTag } from "@/lib/wiki/topics";
import { BRIEF_TAG, DERIVED_DOC_KINDS } from "@/lib/wiki/sources";

/**
 * L0 确定性归属（主题页编译一致性方案 §5.3）。
 *
 * 文档转正 / 导入 / 标签变更时回答一个问题：**这篇文档现在算什么？**
 *
 *   - `merge-suggested`：唯一一个主题页的标签交集最多 → 提示「待并入」；
 *   - `ambiguous`：多个主题并列 → 交给 L1 批量编译判断（B6）；
 *   - `pending-cluster`：没有主题页命中，但同标签文档 ≥3 篇 → 待编译簇；
 *   - `already-covered`：已被某个主题页声明为来源 → 无需任何动作；
 *   - `unfiled`：都不命中 → 待归档（就是 Wiki 的未归档列表）。
 *
 * 三条口径约束：
 *   1. **不写任何数据**：只做判定 + 结构化日志。来源声明仍只由人工签收写入；
 *   2. 与 `topics.ts` 派生层同口径（标签归一、伪标签剔除、草稿主题不算覆盖），
 *      否则会出现"日志说建议并入、页面却显示未归档"；
 *   3. 失败只降级为一行日志，绝不阻塞文档写入。
 */

export interface MembershipTopicRef {
  id: string;
  title: string;
  /** 主题标签（已归一、去伪标签）。 */
  tags: string[];
  /** 已声明的来源（用于判断"已经并过了"）。 */
  sourceIds: string[];
  pinned: boolean;
  updatedAt: number;
}

export type MembershipDecision =
  | {
      action: "merge-suggested";
      topicId: string;
      topicTitle: string;
      /** 与主题页标签的交集大小。 */
      shared: number;
    }
  | { action: "ambiguous"; topicIds: string[] }
  | { action: "pending-cluster"; tag: string; clusterSize: number }
  | { action: "already-covered"; topicId: string; topicTitle: string }
  | { action: "unfiled"; tag: string | null; clusterSize: number };

/** 待编译簇的门槛：同标签正式文档至少 3 篇才值得编一篇主题页（与 clusters 一致）。 */
export const MEMBERSHIP_CLUSTER_MIN = 3;

/** 文档标签与主题标签的交集（都先归一；去重后计数）。 */
function sharedTagCount(docTags: readonly string[], topicTags: readonly string[]): number {
  const topicSet = new Set(topicTags);
  let shared = 0;
  for (const tag of new Set(docTags)) if (topicSet.has(tag)) shared += 1;
  return shared;
}

/**
 * 纯判定（verify 直测）：不碰数据库，输入就是取数层给的两样东西——
 * 文档标签、候选主题，以及「该文档主标签下同主题正式文档数」。
 */
export function decideMembership(input: {
  docId: string;
  docTags: readonly string[];
  topics: readonly MembershipTopicRef[];
  /** 每个标签对应的同主题正式文档数（含本文档本身）。 */
  clusterSizes: Readonly<Record<string, number>>;
}): MembershipDecision {
  // 已是某篇主题页的来源：不再提示并入，也不去凑别的主题的「待并入」。
  const declaredBy = input.topics.find((topic) => topic.sourceIds.includes(input.docId));
  if (declaredBy) {
    return {
      action: "already-covered",
      topicId: declaredBy.id,
      topicTitle: declaredBy.title,
    };
  }

  const docTags = [...new Set(input.docTags.map(normalizeTag).filter(Boolean))];
  const hits = input.topics
    .map((topic) => ({ topic, shared: sharedTagCount(docTags, topic.tags) }))
    .filter((hit) => hit.shared > 0);

  if (hits.length > 0) {
    const max = Math.max(...hits.map((hit) => hit.shared));
    const top = hits.filter((hit) => hit.shared === max);
    if (top.length === 1) {
      return {
        action: "merge-suggested",
        topicId: top[0].topic.id,
        topicTitle: top[0].topic.title,
        shared: max,
      };
    }
    return {
      action: "ambiguous",
      topicIds: top.map((hit) => hit.topic.id).sort((a, b) => a.localeCompare(b)),
    };
  }

  // 没有主题页命中：按"最像一簇"的标签判定（同标签文档数最多者优先，
  // 并列时按标签字典序，保证同一份数据永远得到同一个结论）。
  const ranked = docTags
    .map((tag) => ({ tag, size: input.clusterSizes[tag] ?? 0 }))
    .sort((a, b) => b.size - a.size || a.tag.localeCompare(b.tag));
  const primary = ranked[0];
  if (primary && primary.size >= MEMBERSHIP_CLUSTER_MIN) {
    return { action: "pending-cluster", tag: primary.tag, clusterSize: primary.size };
  }
  return {
    action: "unfiled",
    tag: primary?.tag ?? null,
    clusterSize: primary?.size ?? 0,
  };
}

/** 标签集合是否真的变了（PATCH 里 body.tags 与库内 JSON 的比较）。 */
export function tagsDiffer(storedJson: string, nextTags: readonly string[]): boolean {
  let stored: unknown;
  try {
    stored = JSON.parse(storedJson);
  } catch {
    return true;
  }
  if (!Array.isArray(stored)) return true;
  const before = new Set(stored.filter((tag): tag is string => typeof tag === "string").map(normalizeTag));
  const after = new Set(nextTags.map(normalizeTag).filter(Boolean));
  if (before.size !== after.size) return true;
  for (const tag of after) if (!before.has(tag)) return true;
  return false;
}

/* ------------------------------ DB 取数 ------------------------------ */

async function loadTopicRefs(ownerId: string): Promise<MembershipTopicRef[]> {
  const rows = await prisma.document.findMany({
    where: { ownerId, docKind: "synthesis", inbox: false },
    orderBy: { updatedAt: "desc" },
    take: 200,
    select: {
      id: true,
      title: true,
      tags: true,
      aiTags: true,
      sourceDocIds: true,
      pinned: true,
      updatedAt: true,
    },
  });
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    tags: documentTopicTags({ tags: row.tags, aiTags: row.aiTags }),
    sourceIds: parseStringArray(row.sourceDocIds),
    pinned: row.pinned,
    updatedAt: row.updatedAt.getTime(),
  }));
}

/**
 * 目标标签下有多少篇正式文档（含本文档）。
 *
 * 先用 `contains` 做粗召回（JSON 数组列存不了精确集合查询），再在内存里按
 * 归一后的标签精确过滤——与 `buildTopicIndex` 的判定完全一致。
 * 500 条封顶：门槛只有 3，没必要为超大库做全表统计。
 */
async function countClusterSizes(
  ownerId: string,
  tags: readonly string[],
): Promise<Record<string, number>> {
  if (tags.length === 0) return {};
  const rows = await prisma.document.findMany({
    where: {
      AND: [
        { ownerId, inbox: false },
        { docKind: { notIn: [...DERIVED_DOC_KINDS] } },
        { NOT: { tags: { contains: `"${BRIEF_TAG}"` } } },
        {
          OR: tags.flatMap((tag) => [
            { tags: { contains: `"${tag}"` } },
            { aiTags: { contains: `"${tag}"` } },
          ]),
        },
      ],
    },
    take: 500,
    select: { tags: true, aiTags: true },
  });

  const wanted = new Set(tags);
  const sizes: Record<string, number> = {};
  for (const row of rows) {
    for (const tag of documentTopicTags(row)) {
      if (wanted.has(tag)) sizes[tag] = (sizes[tag] ?? 0) + 1;
    }
  }
  return sizes;
}

/**
 * 对一篇正式文档做归属判定（不写库）。
 * 草稿 / 派生内容 / 简报直接返回 null——它们不参与主题覆盖。
 */
export async function evaluateDocMembership(
  ownerId: string,
  docId: string,
): Promise<MembershipDecision | null> {
  const doc = await prisma.document.findFirst({
    where: { id: docId, ownerId },
    select: { tags: true, aiTags: true, inbox: true, docKind: true },
  });
  if (!doc || doc.inbox) return null;
  if ((DERIVED_DOC_KINDS as readonly string[]).includes(doc.docKind)) return null;

  const tags = documentTopicTags(doc);
  const [topics, clusterSizes] = await Promise.all([
    loadTopicRefs(ownerId),
    countClusterSizes(ownerId, tags),
  ]);
  return decideMembership({ docId, docTags: tags, topics, clusterSizes });
}

/**
 * 写入点用的入口：判定 + 一行结构化日志，**永不抛错**。
 * `reason` 记录触发来源（published / import / tags / proposal），便于复盘。
 */
export async function evaluateAndLogMembership(
  ownerId: string,
  docId: string,
  reason: "published" | "import" | "tags" | "proposal",
): Promise<MembershipDecision | null> {
  try {
    const decision = await evaluateDocMembership(ownerId, docId);
    if (!decision) return null;
    logEvent("wiki.membership", { reason, docId, ...decision });
    return decision;
  } catch (e) {
    logEvent("wiki.membership", {
      reason,
      docId,
      outcome: "error",
      message: e instanceof Error ? e.message.slice(0, 200) : String(e),
    });
    return null;
  }
}

/** fire-and-forget 版本：调用点不 await，失败只留日志（不阻塞文档写入）。 */
export function notifyMembership(
  ownerId: string,
  docId: string,
  reason: "published" | "import" | "tags" | "proposal",
): void {
  void evaluateAndLogMembership(ownerId, docId, reason);
}
