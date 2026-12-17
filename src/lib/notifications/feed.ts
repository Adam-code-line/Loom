/**
 * 统一通知中心的纯函数：把「待签收提案 / 最近任务完成 / 协作动态 / 知识库更新」
 * 四路数据合并成一个 feed，计算未读数。
 *
 * 这个文件不碰 IO：标签/标题在调用方（API）查库后拼好传进来，这里只做
 * 合并、过滤、计数、排序——verify 可直测，口径改了测试先红。
 *
 * 设计要点：
 * - 提案是 actionable：只要 pending 就一直算未读，直到被签收（不靠游标）。
 * - 任务完成是信息性：用「已见游标」tasksSeenAt 过滤出"上次打开铃铛之后新结束"的项；
 *   同时加一个回看窗口，避免首次接入时把历史完成全涌进来。
 * - 协作动态沿用既有 readAt 语义：readAt 为 null 算未读。
 * - 知识库更新是信息性**聚合项**（F1）：`wikiSeenAt` 之后有更新才出现恰 1 条，
 *   与「自你上次来」顶部弹层共用游标（打开「全部」推进游标即视为已读，不靠铃铛关闭推进）。
 */

import { formatRelativeTime, markdownToPlainText } from "@/lib/format";
import { KIND_LABELS, type TaskKind } from "@/lib/agent/types";
import { describeWikiUpdateCounts, type WikiUpdateCounts } from "@/lib/wiki/updates-pure";

/** 任务完成项的回看窗口（毫秒）：超过就不再当"新完成"推（仍在 /today 历史可见）。 */
export const NOTIFICATION_TASK_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** 徽标封顶，防止数字撑爆图标（与 ActivityBell 一致）。 */
export const NOTIFICATION_BADGE_CAP = 99;

export type NotificationItem =
  | {
      id: string;
      type: "proposal";
      proposalId: string;
      taskId: string;
      kind: string;
      kindLabel: string;
      title: string;
      detail: string;
      timeLabel: string;
      createdAt: number;
      lowRisk: boolean;
      /** 可选展开明细（目前 wiki_structure 的逐项移动 / 新建；留空不渲染）。 */
      details?: string[];
    }
  | {
      id: string;
      type: "task";
      taskId: string;
      taskKindLabel: string;
      title: string;
      detail: string;
      timeLabel: string;
      createdAt: number;
      finishedAt: number;
      outcome: "done" | "failed";
      error: string | null;
    }
  | {
      id: string;
      type: "collab";
      collabType: string;
      text: string;
      documentId: string;
      timeLabel: string;
      createdAt: number;
      read: boolean;
    }
  | {
      id: string;
      type: "knowledge";
      /** 聚合文案：「知识库有更新：2 项索引变动、5 个主题页更新、3 篇文档更新」。 */
      text: string;
      counts: WikiUpdateCounts;
      href: string;
      timeLabel: string;
      createdAt: number;
    };

/** 调用方传进来的待签收提案（kindLabel/title/detail 已由 API 拼好）。 */
export interface FeedProposal {
  id: string;
  taskId: string;
  kind: string;
  kindLabel: string;
  title: string;
  detail: string;
  rationale: string;
  createdAt: number;
  lowRisk: boolean;
  /** 可选展开明细（wiki_structure 的移动 / 新建逐项文案）。 */
  details?: string[];
}

/** 调用方传进来的最近完成/失败任务。 */
export interface FeedTask {
  id: string;
  kind: string;
  goal: string;
  status: "done" | "failed";
  finishedAt: number;
  error: string | null;
  pendingProposals: number;
}

/** 调用方传进来的协作动态。 */
export interface FeedCollab {
  id: string;
  type: string;
  text: string;
  documentId: string;
  createdAt: number;
  read: boolean;
}

export interface BuildFeedInput {
  proposals: readonly FeedProposal[];
  tasks: readonly FeedTask[];
  collabs: readonly FeedCollab[];
  /** 上次打开铃铛时推进到的时间戳；null 表示从未打开过（首次接入）。 */
  tasksSeenAt: number | null;
  /** 自 `wikiSeenAt` 以来的知识库更新计数（全 0 表示无未读聚合项）。 */
  wikiCounts: WikiUpdateCounts;
  /** 当前时间（注入便于测试）。 */
  now: number;
  /** 在途任务数（决定轮询频率，直接透传给客户端）。 */
  inFlight: number;
}

export interface BuiltFeed {
  items: NotificationItem[];
  unreadCount: number;
  inFlight: number;
}

function taskKindLabel(kind: string): string {
  return KIND_LABELS[kind as TaskKind] ?? kind;
}

function taskTitle(t: FeedTask): string {
  if (t.goal) {
    const plain = markdownToPlainText(t.goal, 40);
    if (plain) return plain;
  }
  return taskKindLabel(t.kind);
}

function taskDetail(t: FeedTask): string {
  if (t.status === "failed") {
    return t.error ? `失败：${t.error.slice(0, 80)}` : "任务失败";
  }
  if (t.pendingProposals > 0) {
    return `产出 ${t.pendingProposals} 条提案待签收`;
  }
  return "已完成";
}

/**
 * 合并四路数据成统一 feed。
 *
 * 过滤规则：
 * - 任务：finishedAt > tasksSeenAt（游标之后才算"新"）且 finishedAt >= now - 窗口；
 *   tasksSeenAt 为 null 时退化为 0，首次接入只展示窗口内的最近完成。
 * - 知识库：`wikiCounts.total > 0` 时生成恰 1 条 knowledge 聚合项（未读计 1）。
 */
export function buildNotificationFeed(input: BuildFeedInput): BuiltFeed {
  const { proposals, tasks, collabs, tasksSeenAt, wikiCounts, now, inFlight } = input;
  const windowStart = now - NOTIFICATION_TASK_WINDOW_MS;
  const seenCutoff = tasksSeenAt ?? 0;

  const newTasks = tasks.filter(
    (t) => t.finishedAt > seenCutoff && t.finishedAt >= windowStart,
  );

  const proposalItems: NotificationItem[] = proposals.map((p) => ({
    id: `proposal:${p.id}`,
    type: "proposal",
    proposalId: p.id,
    taskId: p.taskId,
    kind: p.kind,
    kindLabel: p.kindLabel,
    title: p.title,
    detail: p.detail,
    timeLabel: formatRelativeTime(p.createdAt),
    createdAt: p.createdAt,
    lowRisk: p.lowRisk,
    ...(p.details && p.details.length > 0 ? { details: p.details } : {}),
  }));

  const taskItems: NotificationItem[] = newTasks.map((t) => ({
    id: `task:${t.id}`,
    type: "task",
    taskId: t.id,
    taskKindLabel: taskKindLabel(t.kind),
    title: taskTitle(t),
    detail: taskDetail(t),
    timeLabel: formatRelativeTime(t.finishedAt),
    createdAt: t.finishedAt,
    finishedAt: t.finishedAt,
    outcome: t.status,
    error: t.error,
  }));

  const collabItems: NotificationItem[] = collabs.map((c) => ({
    id: `collab:${c.id}`,
    type: "collab",
    collabType: c.type,
    text: c.text,
    documentId: c.documentId,
    timeLabel: formatRelativeTime(c.createdAt),
    createdAt: c.createdAt,
    read: c.read,
  }));

  // 知识回流：只 1 条聚合项，未读数按 1 计（不逐条刷屏）。
  const knowledgeItems: NotificationItem[] =
    wikiCounts.total > 0 && wikiCounts.latestAt !== null
      ? [
          {
            id: "knowledge",
            type: "knowledge",
            text: `知识库有更新：${describeWikiUpdateCounts(wikiCounts)}`,
            counts: wikiCounts,
            href: "/docs/wiki#wiki-updates",
            timeLabel: formatRelativeTime(wikiCounts.latestAt),
            createdAt: wikiCounts.latestAt,
          },
        ]
      : [];

  // 统一按时间倒序；客户端再按 type 分「待处理 / 最近动态」两段渲染。
  const items = [...proposalItems, ...taskItems, ...collabItems, ...knowledgeItems].sort(
    (a, b) => b.createdAt - a.createdAt,
  );

  const unreadCount = Math.min(
    proposals.length +
      newTasks.length +
      collabs.filter((c) => !c.read).length +
      knowledgeItems.length,
    NOTIFICATION_BADGE_CAP,
  );

  return { items, unreadCount, inFlight };
}

export type ActionableNotificationItem =
  | Extract<NotificationItem, { type: "proposal" }>
  | (Extract<NotificationItem, { type: "task" }> & { outcome: "failed" });

export type InformationalNotificationItem =
  | (Extract<NotificationItem, { type: "task" }> & { outcome: "done" })
  | Extract<NotificationItem, { type: "collab" }>
  | Extract<NotificationItem, { type: "knowledge" }>;

/** 待处理段：需要动手的（待签收提案 + 失败任务）。 */
export function isActionable(item: NotificationItem): item is ActionableNotificationItem {
  return item.type === "proposal" || (item.type === "task" && item.outcome === "failed");
}

/** 最近动态段：信息性的（已完成任务 + 协作动态 + 知识库更新聚合项）。 */
export function isInformational(item: NotificationItem): item is InformationalNotificationItem {
  return !isActionable(item);
}
