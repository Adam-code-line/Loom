import { prisma } from "@/lib/db";
import {
  countInboxByKind,
  inboxSourceKind,
  INBOX_SOURCE_LABELS,
  type InboxSourceKind,
} from "@/lib/documents/taxonomy";
import { formatRelativeTime, markdownToPlainText } from "@/lib/format";

import {
  parseProposalPayload,
  type EditPayload,
  type LinkSuggestionsPayload,
  type MovePayload,
  type NewDocPayload,
  type TagsPayload,
  type WikiStructurePayload,
} from "./proposals";
import { STALE_PROPOSAL_STATUSES } from "./proposal-status";
import { loadAgentSignals, type SignalSnapshot } from "./signals";
import { ACTIVE_TASK_STATUSES, IN_FLIGHT_TASK_STATUSES } from "./task-status";
import { PROPOSAL_KIND_LABELS, type ProposalKind } from "./types";

/**
 * 统一「待处理」读模型（docs/05-对话与Agent/对话与Agent边界收敛方案.md D2/B2）。
 *
 * 之前 `/today` 与 `/tasks` 各自查一遍待签收、失效、信号，口径靠人工对齐。
 * 这里把四类**待处理**一次查齐：
 *   - 整理草稿（inbox=true，按来源分类：对话 / 剪藏 / 主题待转正）
 *   - 待签收提案（pending）
 *   - 失效 / 被取代提案（stale / superseded）
 *   - 进行中的任务（queued / running / awaiting_review）
 *
 * 只做读取与视图映射，不写库；页面仍然各自决定怎么展示。
 * 纯映射函数（summarizeProposal / summarizeInboxDoc）不碰 prisma，verify 可直测。
 */

export interface WorkInboxDoc {
  id: string;
  title: string;
  summary: string | null;
  updatedAt: Date;
  docKind: string | null;
  sourceConversationId: string | null;
  sourceType: string | null;
  sourceUrl: string | null;
}

export interface WorkProposal {
  id: string;
  taskId: string;
  kind: string;
  targetDocId: string | null;
  payload: string;
  rationale: string;
  createdAt: Date;
  status: string;
}

export interface WorkTask {
  id: string;
  kind: string;
  status: string;
  goal: string;
  budget: string;
  output: string;
  error: string | null;
  createdAt: Date;
}

export interface WorkOverview {
  inboxDocs: WorkInboxDoc[];
  pendingProposals: WorkProposal[];
  staleProposals: WorkProposal[];
  activeTasks: WorkTask[];
  signals: SignalSnapshot;
  counts: {
    inbox: number;
    /** 收件箱按来源分类的全量计数（不等于上面两个带 take 的列表长度）。 */
    inboxByKind: Record<InboxSourceKind, number>;
    pendingProposals: number;
    staleProposals: number;
    activeTasks: number;
  };
}

export interface LoadWorkOverviewOptions {
  inboxLimit?: number;
  proposalLimit?: number;
  staleLimit?: number;
  taskLimit?: number;
}

const DEFAULT_LIMITS = {
  inboxLimit: 20,
  proposalLimit: 100,
  staleLimit: 20,
  taskLimit: 20,
} as const;

export async function loadWorkOverview(
  ownerId: string,
  options: LoadWorkOverviewOptions = {},
): Promise<WorkOverview> {
  const inboxLimit = options.inboxLimit ?? DEFAULT_LIMITS.inboxLimit;
  const proposalLimit = options.proposalLimit ?? DEFAULT_LIMITS.proposalLimit;
  const staleLimit = options.staleLimit ?? DEFAULT_LIMITS.staleLimit;
  const taskLimit = options.taskLimit ?? DEFAULT_LIMITS.taskLimit;

  const [
    inboxDocs,
    inboxKindRows,
    pendingProposals,
    staleProposals,
    activeTasks,
    activeTaskCount,
    signals,
  ] = await Promise.all([
    prisma.document.findMany({
      where: { ownerId, inbox: true },
      orderBy: { updatedAt: "desc" },
      take: inboxLimit,
      select: {
        id: true,
        title: true,
        summary: true,
        updatedAt: true,
        docKind: true,
        sourceConversationId: true,
        sourceType: true,
        sourceUrl: true,
      },
    }),
    // 按来源分类的全量计数：groupBy 聚合（不是 take 后遍历）——§7.2-17。
    prisma.document.groupBy({
      by: ["docKind", "sourceType", "sourceUrl", "sourceConversationId"],
      where: { ownerId, inbox: true },
      _count: { _all: true },
    }),
    prisma.agentProposal.findMany({
      where: { ownerId, status: "pending" },
      orderBy: { createdAt: "asc" },
      take: proposalLimit,
      select: {
        id: true,
        taskId: true,
        kind: true,
        targetDocId: true,
        payload: true,
        rationale: true,
        createdAt: true,
        status: true,
      },
    }),
    prisma.agentProposal.findMany({
      where: { ownerId, status: { in: [...STALE_PROPOSAL_STATUSES] } },
      orderBy: { createdAt: "desc" },
      take: staleLimit,
      select: {
        id: true,
        taskId: true,
        kind: true,
        targetDocId: true,
        payload: true,
        rationale: true,
        createdAt: true,
        status: true,
      },
    }),
    prisma.agentTask.findMany({
      where: { ownerId, status: { in: [...ACTIVE_TASK_STATUSES] } },
      orderBy: { createdAt: "desc" },
      take: taskLimit,
      select: {
        id: true,
        kind: true,
        status: true,
        goal: true,
        budget: true,
        output: true,
        error: true,
        createdAt: true,
      },
    }),
    // 活跃任务列表有 take 上限；计数单独查全量，避免把截断结果当总数。
    prisma.agentTask.count({
      where: { ownerId, status: { in: [...ACTIVE_TASK_STATUSES] } },
    }),
    loadAgentSignals(ownerId),
  ]);

  return {
    inboxDocs,
    pendingProposals,
    staleProposals,
    activeTasks,
    signals,
    counts: {
      // 收件箱 / 待签收用信号层的全量计数（上面两个查询有 take 上限，不能当总数）。
      inbox: signals.inboxCount,
      inboxByKind: countInboxByKind(
        inboxKindRows.map((row) => ({ ...row, count: row._count._all })),
      ),
      pendingProposals: signals.pendingProposals,
      staleProposals: staleProposals.length,
      activeTasks: activeTaskCount,
    },
  };
}

/* ------------------------------ 任务台读模型 ------------------------------ */

export interface TaskBoardTask {
  id: string;
  kind: string;
  status: string;
  goal: string;
  budget: string | null;
  output: string | null;
  error: string | null;
  createdAt: Date;
}

export interface TaskBoard {
  /** 活跃任务：在跑 + 待签收 + 失败待处理，按创建时间倒序，独立于历史限量。 */
  active: TaskBoardTask[];
  /** 最近已收尾任务（done / canceled / expired），仅用于回看。 */
  recent: TaskBoardTask[];
  /** 排队 + 运行的全量计数，不从有限量的 active 数组推导。 */
  inFlightCount: number;
  /** 是否因为上限被截断；UI 必须诚实标注，不能把数组长度当总数。 */
  truncated: { active: boolean; recent: boolean };
}

export interface TaskBoardLimits {
  active: number;
  recent: number;
}

export const DEFAULT_TASK_BOARD_LIMITS: TaskBoardLimits = { active: 200, recent: 30 };

const TASK_BOARD_SELECT = {
  id: true,
  kind: true,
  status: true,
  goal: true,
  budget: true,
  output: true,
  error: true,
  createdAt: true,
} as const;

/**
 * 任务台读模型：活跃任务与最近历史分两条查询。
 *
 * 之前页面只查 `take: 30` 的全部任务，再从中推导活跃数、运行数与自动刷新；
 * 一旦近期收尾任务超过 30 条，较老的待签收 / 失败任务会被挤出页面，
 * 甚至停止自动刷新。这里活跃区单独全量查（有独立上限 + truncated），
 * 历史区才限量。
 */
export async function loadTaskBoard(
  ownerId: string,
  limits: TaskBoardLimits = DEFAULT_TASK_BOARD_LIMITS,
): Promise<TaskBoard> {
  const [activeRows, recentRows, inFlightCount] = await Promise.all([
    prisma.agentTask.findMany({
      where: { ownerId, status: { in: [...ACTIVE_TASK_STATUSES] } },
      orderBy: { createdAt: "desc" },
      take: limits.active + 1,
      select: TASK_BOARD_SELECT,
    }),
    prisma.agentTask.findMany({
      where: { ownerId, status: { notIn: [...ACTIVE_TASK_STATUSES] } },
      orderBy: { createdAt: "desc" },
      take: limits.recent + 1,
      select: TASK_BOARD_SELECT,
    }),
    prisma.agentTask.count({
      where: { ownerId, status: { in: [...IN_FLIGHT_TASK_STATUSES] } },
    }),
  ]);

  return {
    active: activeRows.slice(0, limits.active),
    recent: recentRows.slice(0, limits.recent),
    inFlightCount,
    truncated: {
      active: activeRows.length > limits.active,
      recent: recentRows.length > limits.recent,
    },
  };
}

/* ------------------------------ 纯视图映射（verify 直测） ------------------------------ */

export interface WorkItemSummary {
  id: string;
  kindLabel: string;
  title: string;
  detail: string;
  timeLabel: string;
}

/** 提案行 → 一句人话（/today 的待签收列表、任务卡摘要共用）。 */
export function summarizeProposal(
  row: WorkProposal,
  docTitleOf: (docId: string) => string | undefined,
): WorkItemSummary {
  const kindLabel = PROPOSAL_KIND_LABELS[row.kind as ProposalKind] ?? row.kind;
  const docTitle = row.targetDocId ? (docTitleOf(row.targetDocId) ?? "（文档不可见）") : "";
  let title = docTitle || kindLabel;
  let detail = row.rationale;
  const payload = parseProposalPayload(row.kind, row.payload);
  if (payload && row.kind === "new_doc") {
    const p = payload as NewDocPayload;
    title = p.title;
    detail = markdownToPlainText(p.content, 80);
  } else if (payload && row.kind === "tag_suggestions") {
    const p = payload as TagsPayload;
    detail = `+${p.add.length} / -${p.remove.length} 个标签 · ${row.rationale}`;
  } else if (payload && row.kind === "move") {
    const p = payload as MovePayload;
    detail = `${p.folderId ? "移动到文件夹" : "移回顶层"} · ${row.rationale}`;
  } else if (payload && row.kind === "edit_doc") {
    const p = payload as EditPayload;
    title = p.title || docTitle || kindLabel;
  } else if (payload && row.kind === "link_suggestions") {
    const p = payload as LinkSuggestionsPayload;
    detail = `补 ${p.links.length} 个双链 · ${row.rationale}`;
  } else if (payload && row.kind === "wiki_structure") {
    const p = payload as WikiStructurePayload;
    detail = `移动 ${p.moves.length} 个节点 · 新建 ${p.creates.length} 个索引 · ${row.rationale}`;
  }
  return {
    id: row.id,
    kindLabel,
    title,
    detail,
    timeLabel: formatRelativeTime(row.createdAt.getTime()),
  };
}

/** 收件箱草稿 → 待处理条目（标题 / 摘要 / 去文档确认）。 */
export function summarizeInboxDoc(
  doc: WorkInboxDoc,
): WorkItemSummary & { href: string; sourceKind: InboxSourceKind } {
  const sourceKind = inboxSourceKind(doc);
  return {
    id: `inbox:${doc.id}`,
    kindLabel: INBOX_SOURCE_LABELS[sourceKind],
    title: doc.title,
    detail: doc.summary ? markdownToPlainText(doc.summary, 100) : "（尚未生成摘要）",
    timeLabel: formatRelativeTime(doc.updatedAt.getTime()),
    href: `/docs/${doc.id}`,
    sourceKind,
  };
}
