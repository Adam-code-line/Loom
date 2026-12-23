import { pickDuplicateBriefProposalIds } from "@/lib/agent/cleanup";
import { parseProposalPayload, type NewDocPayload } from "@/lib/agent/proposals";
import { getInFlightWikiCompileTags } from "@/lib/agent/queue";
import { IN_FLIGHT_TASK_STATUSES } from "@/lib/agent/task-status";
import { prisma } from "@/lib/db";
import { isBriefPayload } from "@/lib/documents/brief";
import { briefDocWhere } from "@/lib/documents/taxonomy";
import { formatRelativeTime, markdownToPlainText } from "@/lib/format";
import { getWikiSeenAt } from "@/lib/notifications/cursor";
import {
  loadKnowledgeBadges,
  loadTopicIndex,
  type LoadTopicIndexOptions,
  type TopicIndexBundle,
} from "@/lib/wiki/load";
import { loadWikiIndexTree } from "@/lib/wiki/load-index-tree";

/**
 * 知识库首页（/docs/wiki）的取数与「今日上下文」读模型。
 *
 * 下沉原因（AGENTS §7.2-15 / 评估 P0-1）：页面不得自拼业务口径，也不得直接
 * import Agent 内部实现。今日上下文状态与重复简报计数需要同时读文档、提案与
 * 任务表，因此由应用层读模型（today）组合，页面只接收组装好的视图数据。
 *
 * 依赖方向：today（应用装配层）→ agent / wiki / documents，均为单向。
 */

const BRIEF_PENDING_LIMIT = 50;

export interface WikiBriefSummary {
  state: "active" | "pending" | "doc" | "empty";
  title?: string;
  preview?: string;
  timeLabel?: string;
  isToday?: boolean;
  taskId?: string;
  taskStatus?: string;
  docId?: string;
}

export type WikiHomeBundle = TopicIndexBundle & { inFlightCompileTags: string[] };

/**
 * 带「处理中」编译标签的主题数据（Wiki 首页 / 搜索 / 未归档 / 更新页共用）。
 * 在途标签查询留在应用层，`lib/wiki/load.ts` 不再反向依赖 Agent。
 */
export async function loadTopicIndexView(
  ownerId: string,
  opts: LoadTopicIndexOptions = {},
): Promise<WikiHomeBundle> {
  const [bundle, inFlightTags] = await Promise.all([
    loadTopicIndex(ownerId, opts),
    getInFlightWikiCompileTags(ownerId),
  ]);
  return { ...bundle, inFlightCompileTags: [...inFlightTags].sort() };
}

export interface WikiHomeData {
  bundle: WikiHomeBundle;
  brief: WikiBriefSummary;
  duplicateBriefCount: number;
  badges: Awaited<ReturnType<typeof loadKnowledgeBadges>>;
  navigation: Awaited<ReturnType<typeof loadWikiIndexTree>>;
  wikiSeenAt: Awaited<ReturnType<typeof getWikiSeenAt>>;
}

export async function loadWikiHome(ownerId: string): Promise<WikiHomeData> {
  const now = Date.now();
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);

  const [
    bundle,
    briefProposalRows,
    briefDoc,
    activeBriefTasks,
    badges,
    navigation,
    wikiSeenAt,
  ] = await Promise.all([
    loadTopicIndexView(ownerId),
    prisma.agentProposal.findMany({
      where: { ownerId, status: "pending", kind: "new_doc" },
      orderBy: { createdAt: "asc" },
      take: BRIEF_PENDING_LIMIT,
      select: { id: true, payload: true, createdAt: true },
    }),
    prisma.document.findFirst({
      where: { ownerId, ...briefDocWhere() },
      orderBy: { updatedAt: "desc" },
      select: { id: true, title: true, summary: true, content: true, updatedAt: true },
    }),
    prisma.agentTask.findMany({
      where: {
        ownerId,
        kind: "daily_brief",
        status: { in: [...IN_FLIGHT_TASK_STATUSES] },
      },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, status: true, createdAt: true },
    }),
    loadKnowledgeBadges(ownerId),
    loadWikiIndexTree(ownerId),
    getWikiSeenAt(ownerId),
  ]);

  // ── 今日上下文：在飞 → 待签收 → 已定稿 → 空 ──
  const briefProposals = briefProposalRows.flatMap((row) => {
    const payload = parseProposalPayload("new_doc", row.payload) as NewDocPayload | null;
    if (!payload || !isBriefPayload(payload)) return [];
    return [{ row, payload }];
  });
  const latestBrief = briefProposals.at(-1) ?? null;
  const activeBrief = activeBriefTasks[0] ?? null;

  let brief: WikiBriefSummary = { state: "empty" };
  if (activeBrief) {
    brief = {
      state: "active",
      taskId: activeBrief.id,
      taskStatus: activeBrief.status,
      isToday: activeBrief.createdAt.getTime() >= todayStart.getTime(),
    };
  } else if (latestBrief) {
    brief = {
      state: "pending",
      title: latestBrief.payload.title,
      preview: markdownToPlainText(latestBrief.payload.content, 320),
      timeLabel: formatRelativeTime(latestBrief.row.createdAt.getTime()),
      isToday: latestBrief.row.createdAt.getTime() >= todayStart.getTime(),
    };
  } else if (briefDoc) {
    brief = {
      state: "doc",
      title: briefDoc.title,
      preview: markdownToPlainText(briefDoc.summary || briefDoc.content, 320),
      timeLabel: formatRelativeTime(briefDoc.updatedAt.getTime()),
      docId: briefDoc.id,
      isToday: briefDoc.updatedAt.getTime() >= todayStart.getTime(),
    };
  }

  const duplicateBriefCount =
    Math.max(0, activeBriefTasks.length - 1) +
    pickDuplicateBriefProposalIds(
      briefProposals.map(({ row }) => ({
        id: row.id,
        payload: row.payload,
        createdAt: row.createdAt,
      })),
    ).length;

  return {
    bundle,
    brief,
    duplicateBriefCount,
    badges,
    navigation,
    wikiSeenAt,
  };
}
