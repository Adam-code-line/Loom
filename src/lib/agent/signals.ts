import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { parseStringArray } from "@/lib/db-mappers";

/**
 * 轻量信号层（docs/Agent编排优化建议.md §5.3，B4）。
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

export type SignalKind =
  | "inbox_backlog"
  | "proposal_backlog"
  | "stale_topic"
  | "unread_comments";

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

export interface SignalSnapshot {
  inboxCount: number;
  pendingProposals: number;
  unreadComments: number;
  staleTopics: number;
  lastLintAt: Date | null;
}

/** 纯函数：把原始计数转成展示信号（verify 直测，不碰库）。 */
export function deriveSignals(snapshot: SignalSnapshot): AgentSignal[] {
  const signals: AgentSignal[] = [];
  if (snapshot.inboxCount >= INBOX_BACKLOG_MIN) {
    signals.push({
      kind: "inbox_backlog",
      label: `收件箱积了 ${snapshot.inboxCount} 份草稿`,
      hint: "让 Agent 为草稿建议标签与目录，产出提案等你签收",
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
  if (snapshot.staleTopics > 0) {
    signals.push({
      kind: "stale_topic",
      label: `${snapshot.staleTopics} 个主题页已过期`,
      hint: "来源文档有更新——重新编译会把最新结论并入主题页，保留人工内容",
      action: "wiki_compile",
    });
  }
  if (snapshot.unreadComments > 0) {
    signals.push({
      kind: "unread_comments",
      label: `${snapshot.unreadComments} 条未读评论`,
      hint: "共享文档里有新评论，去看看并回复",
      href: "/docs",
    });
  }
  return signals;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 读取一次信号快照（4 次查询，全部确定性；页面并行调用）。
 * lastLintAt 供"距上次体检 N 天"这类既有建议复用。
 */
export async function loadAgentSignals(ownerId: string): Promise<SignalSnapshot> {
  const vis = await loadVisibility(ownerId);
  const [inboxCount, pendingProposals, lastLint, topics, comments, readStates] =
    await Promise.all([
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
        where: { ownerId, docKind: "synthesis", inbox: false },
        select: { sourceDocIds: true, updatedAt: true },
        take: 500,
      }),
      // 未读评论：别人发的、我能看到的文档下的评论（自己发的不算）。
      prisma.documentComment.findMany({
        where: {
          authorId: { not: ownerId },
          document: { is: docVisibleWhere(vis) },
        },
        orderBy: { createdAt: "desc" },
        take: 500,
        select: { documentId: true, createdAt: true },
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
  const staleTopics = topics.filter((doc) =>
    parseStringArray(doc.sourceDocIds).some(
      (id) => (sourceUpdatedAt.get(id) ?? 0) > doc.updatedAt.getTime(),
    ),
  ).length;

  // 无已读记录 = 全部已读（与 DocumentReadState 的既有语义一致）。
  const lastReadAt = new Map(
    readStates.map((state) => [state.documentId, state.lastReadAt.getTime()]),
  );
  const unreadComments = comments.filter((comment) => {
    const seen = lastReadAt.get(comment.documentId);
    return seen !== undefined && comment.createdAt.getTime() > seen;
  }).length;

  return {
    inboxCount,
    pendingProposals,
    unreadComments,
    staleTopics,
    lastLintAt: lastLint?.createdAt ?? null,
  };
}

/** "距上次体检 N 天"（null = 从没跑过）。供页面建议条复用。 */
export function lintAgeDays(snapshot: SignalSnapshot, now: number = Date.now()): number | null {
  return snapshot.lastLintAt
    ? Math.floor((now - snapshot.lastLintAt.getTime()) / DAY_MS)
    : null;
}
