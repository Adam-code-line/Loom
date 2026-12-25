import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { mergedDocWhere, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { normalizeTag } from "@/lib/documents/tags";
import { parseStringArray } from "@/lib/db-mappers";
import { logEvent } from "@/lib/observability";

/**
 * 轻量信号层（docs/05-对话与Agent/Agent编排优化建议.md §5.3，B4）。
 *
 * 不建待办表、不引后台扫描器：信号在**页面打开时现算**（与 A3 的
 * "打开任务台那一刻判断"同一取舍），零新依赖。四个信号：
 *   - 收件箱积压（达阈值 → 可下发 inbox_triage）；
 *   - 提案积压（达阈值 → 去签收，不自动处理）；
 *   - 主题页过期（来源文档比主题页新 → 可重编译 wiki_compile）；
 *   - 共享/共享给我文档的未读评论（去文档看）。
 *
 * `/today` 与任务台共用这个 loader，避免两页各算一套导致口径漂移。
 */

/** 收件箱达到多少篇才提示整理（与旧页面口径一致）。 */
export const INBOX_BACKLOG_MIN = 5;
/** 待签收提案达到多少条算"积压"（签收不过来时新提案会盖过旧提案）。 */
export const PENDING_BACKLOG_MIN = 10;

/**
 * 过期主题 / 未读评论的单次扫描上限（M8）：这是性能上限，不是业务全集——
 * 超出时计数标 truncated，UI 显示「≥N」，不得当精确数。
 */
const STALE_TOPIC_SCAN_LIMIT = 500;
const UNREAD_COMMENT_SCAN_LIMIT = 500;

export type SignalKind =
  | "inbox_backlog"
  | "proposal_backlog"
  | "stale_topic"
  | "unread_comments"
  | "hot_topic";

/** 信号可直接下发的任务模板（与 SuggestionBar 的按钮口径一致）。 */
export type SignalAction = "inbox_triage" | "wiki_compile";

/** 一条可展示的信号：有 action 可一键下发，否则跳 href。 */
export interface AgentSignal {
  kind: SignalKind;
  label: string;
  hint: string;
  action?: SignalAction;
  href?: string;
}

/**
 * 计数信号：`truncated` = 有上限扫描被截断，`value` 只是下界，UI 必须显示「≥N」
 * （§7.2-17：`take` 的结果不是业务全集，不得当精确计数展示）。
 */
export interface SignalCount {
  value: number;
  truncated: boolean;
}

/** 有上限扫描的计数：total 超出扫描量即截断（M8）。 */
export function cappedCount(scanned: number, total: number): SignalCount {
  return { value: scanned, truncated: total > scanned };
}

export interface SignalSnapshot {
  inboxCount: number;
  pendingProposals: number;
  unreadComments: SignalCount;
  staleTopics: SignalCount;
  /** 近 30 天反复被引用、但还没有主题页覆盖的标签数（P3-2）。 */
  hotTopics?: number;
  lastLintAt: Date | null;
}

/** 「≥N」表示截断扫描的下界；未截断时就是精确值。 */
function countLabel(count: SignalCount): string {
  return `${count.truncated ? "≥" : ""}${count.value}`;
}

/** 纯函数：把原始计数转成展示信号（verify 直测，不碰库）。 */
export function deriveSignals(snapshot: SignalSnapshot): AgentSignal[] {
  const signals: AgentSignal[] = [];
  if (snapshot.inboxCount >= INBOX_BACKLOG_MIN) {
    signals.push({
      kind: "inbox_backlog",
      label: `收件箱积了 ${snapshot.inboxCount} 份草稿`,
      hint: "让 Agent 为草稿建议标签与文件夹，产出提案等你签收",
      action: "inbox_triage",
    });
  }
  if (snapshot.pendingProposals >= PENDING_BACKLOG_MIN) {
    signals.push({
      kind: "proposal_backlog",
      label: `${snapshot.pendingProposals} 条提案待签收`,
      hint: "先清掉积压：新提案会盖过同一文档的旧提案，攒着只会更难审",
      href: "/today?view=all#review",
    });
  }
  if (snapshot.staleTopics.value > 0) {
    signals.push({
      kind: "stale_topic",
      label: `${countLabel(snapshot.staleTopics)} 个主题页已过期`,
      hint: "来源文档有更新——重新编译会把最新结论并入主题页，保留人工内容",
      action: "wiki_compile",
    });
  }
  if ((snapshot.hotTopics ?? 0) > 0) {
    signals.push({
      kind: "hot_topic",
      label: `${snapshot.hotTopics} 个高频主题还没有主题页`,
      hint: "近 30 天被反复引用——整理成主题页后，回答不用每次从片段里重新拼",
      action: "wiki_compile",
    });
  }
  if (snapshot.unreadComments.value > 0) {
    signals.push({
      kind: "unread_comments",
      label: `${countLabel(snapshot.unreadComments)} 条未读评论`,
      hint: "共享文档里有新评论，去看看并回复",
      href: "/docs/all",
    });
  }
  return signals;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/* ── P3-2：命中驱动的编译建议（纯函数，verify 直测） ───────────────── */

/** 同一主题近 30 天被引用多少次才建议编译。 */
export const HOT_TOPIC_MIN_HITS = 3;
/** 统计窗口（天）。 */
export const HOT_TOPIC_WINDOW_DAYS = 30;

export interface HotTopicCandidate {
  tag: string;
  hits: number;
  docIds: string[];
}

/** 从助手消息正文里数 source 块声明的 docId（只认 `"docId":"..."`）。 */
export function countSourceHits(contents: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const content of contents) {
    if (!content.includes("source")) continue;
    const re = /"docId"\s*:\s*"([A-Za-z0-9_-]{4,64})"/g;
    for (const match of content.matchAll(re)) {
      counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * 高频且未被主题页覆盖的标签。
 *
 * 只做"提示"：按标签聚合命中次数，排除已有正式主题页覆盖的标签
 * （coveredTags = 所有 synthesis 页的人工 ∪ AI 标签），达阈值才列出。
 */
export function hotUncoveredTopics(
  docs: ReadonlyArray<{ id: string; tags: string[] }>,
  hitCounts: ReadonlyMap<string, number>,
  coveredTags: ReadonlySet<string>,
  minHits: number = HOT_TOPIC_MIN_HITS,
): HotTopicCandidate[] {
  const tagHits = new Map<string, number>();
  const tagDocs = new Map<string, Set<string>>();
  const covered = new Set([...coveredTags].map(normalizeTag));

  for (const doc of docs) {
    const hits = hitCounts.get(doc.id) ?? 0;
    if (hits <= 0) continue;
    for (const raw of new Set(doc.tags)) {
      const tag = normalizeTag(raw);
      if (!tag || covered.has(tag)) continue;
      tagHits.set(tag, (tagHits.get(tag) ?? 0) + hits);
      const ids = tagDocs.get(tag) ?? new Set<string>();
      ids.add(doc.id);
      tagDocs.set(tag, ids);
    }
  }

  return [...tagHits.entries()]
    .filter(([, hits]) => hits >= minHits)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh"))
    .map(([tag, hits]) => ({ tag, hits, docIds: [...(tagDocs.get(tag) ?? [])] }));
}

/**
 * 读取一次信号快照（4 次查询，全部确定性；页面并行调用）。
 * lastLintAt 供"距上次体检 N 天"这类既有建议复用。
 */
export async function loadAgentSignals(ownerId: string): Promise<SignalSnapshot> {
  const vis = await loadVisibility(ownerId);
  const [
    inboxCount,
    pendingProposals,
    lastLint,
    topics,
    topicTotal,
    comments,
    commentTotal,
    readStates,
  ] = await Promise.all([
    prisma.document.count({ where: { ownerId, inbox: true } }),
    prisma.agentProposal.count({ where: { ownerId, status: "pending" } }),
    prisma.agentTask.findFirst({
      where: {
        ownerId,
        kind: "lint_audit",
        status: { in: ["done", "awaiting_review"] },
      },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
    // 主题页过期：sourceDocIds 是 JSON 字符串列，SQL 里数不了元素，取候选集在 JS 里比。
    prisma.document.findMany({
      where: { ownerId, docKind: TOPIC_DOC_KIND, inbox: false, ...mergedDocWhere() },
      select: { sourceDocIds: true, updatedAt: true },
      take: STALE_TOPIC_SCAN_LIMIT,
    }),
    prisma.document.count({
      where: { ownerId, docKind: TOPIC_DOC_KIND, inbox: false, ...mergedDocWhere() },
    }),
    // 未读评论：别人发的、我能看到的文档下的评论（自己发的不算）。
    prisma.documentComment.findMany({
      where: {
        authorId: { not: ownerId },
        document: { is: docVisibleWhere(vis) },
      },
      orderBy: { createdAt: "desc" },
      take: UNREAD_COMMENT_SCAN_LIMIT,
      select: { documentId: true, createdAt: true },
    }),
    prisma.documentComment.count({
      where: {
        authorId: { not: ownerId },
        document: { is: docVisibleWhere(vis) },
      },
    }),
    prisma.documentReadState.findMany({
      where: { userId: ownerId },
      select: { documentId: true, lastReadAt: true },
    }),
  ]);

  const sourceIds = [...new Set(topics.flatMap((doc) => parseStringArray(doc.sourceDocIds)))];
  const sources = sourceIds.length
    ? await prisma.document.findMany({
        where: { id: { in: sourceIds } },
        select: { id: true, updatedAt: true },
      })
    : [];
  const sourceUpdatedAt = new Map(sources.map((doc) => [doc.id, doc.updatedAt.getTime()]));
  const staleTopics = cappedCount(
    topics.filter((doc) =>
      parseStringArray(doc.sourceDocIds).some(
        (id) => (sourceUpdatedAt.get(id) ?? 0) > doc.updatedAt.getTime(),
      ),
    ).length,
    topicTotal,
  );

  // 无已读记录 = 全部已读（与 DocumentReadState 的既有语义一致）。
  const lastReadAt = new Map(
    readStates.map((state) => [state.documentId, state.lastReadAt.getTime()]),
  );
  const unreadComments = cappedCount(
    comments.filter((comment) => {
      const seen = lastReadAt.get(comment.documentId);
      return seen !== undefined && comment.createdAt.getTime() > seen;
    }).length,
    commentTotal,
  );

  // 截断把「下界/全量」写进事件（M8 / §5.9）：数字被低估这件事必须留痕。
  const truncated: Record<string, string> = {};
  if (staleTopics.truncated) truncated.staleTopics = `${staleTopics.value}/${topicTotal}`;
  if (unreadComments.truncated) {
    truncated.unreadComments = `${unreadComments.value}/${commentTotal}`;
  }
  if (Object.keys(truncated).length > 0) {
    logEvent("agent.signals.truncated", truncated);
  }

  const hotTopics = await loadHotTopicCount(ownerId, vis);

  return {
    inboxCount,
    pendingProposals,
    unreadComments,
    staleTopics,
    hotTopics,
    lastLintAt: lastLint?.createdAt ?? null,
  };
}

/**
 * 近 30 天 source 块声明的高频文档 → 标签 → 未被主题页覆盖的簇数。
 * 限量（300 条消息 / 100 篇文档），不新建统计表——这是"提示"，不是精确报表。
 */
async function loadHotTopicCount(
  ownerId: string,
  vis: Awaited<ReturnType<typeof loadVisibility>>,
): Promise<number> {
  const since = new Date(Date.now() - HOT_TOPIC_WINDOW_DAYS * DAY_MS);
  const messages = await prisma.message.findMany({
    where: {
      role: "assistant",
      createdAt: { gte: since },
      content: { contains: "source" },
      conversation: { ownerId },
    },
    orderBy: { createdAt: "desc" },
    take: 300,
    select: { content: true },
  });
  const hits = countSourceHits(messages.map((message) => message.content));
  if (hits.size === 0) return 0;

  const docIds = [...hits.keys()].slice(0, 100);
  const [docs, topics] = await Promise.all([
    prisma.document.findMany({
      where: { id: { in: docIds }, inbox: false, ...docVisibleWhere(vis) },
      select: { id: true, tags: true },
    }),
    prisma.document.findMany({
      where: { ownerId, docKind: TOPIC_DOC_KIND, inbox: false, ...mergedDocWhere() },
      select: { tags: true },
      take: 500,
    }),
  ]);

  const coveredTags = new Set(topics.flatMap((topic) => parseStringArray(topic.tags)));
  const inputDocs = docs.map((doc) => ({
    id: doc.id,
    tags: parseStringArray(doc.tags),
  }));
  return hotUncoveredTopics(inputDocs, hits, coveredTags).length;
}

/** "距上次体检 N 天"（null = 从没跑过）。供页面建议条复用。 */
export function lintAgeDays(snapshot: SignalSnapshot, now: number = Date.now()): number | null {
  return snapshot.lastLintAt
    ? Math.floor((now - snapshot.lastLintAt.getTime()) / DAY_MS)
    : null;
}
