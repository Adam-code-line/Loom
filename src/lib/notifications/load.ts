/**
 * 通知中心的服务端加载层：把四路数据（待签收提案 / 最近完成任务 / 协作动态 /
 * 知识库更新计数）查出来，喂给 feed.ts 的纯函数合并。不写库，只读。
 *
 * 复用既有查询口径：
 *   - 提案 summarizeProposal 来自 work-overview（同 /today 待签收，不产生第二份）；
 *   - 协作 actor 名 / 文档标题解析同 /api/activities；
 *   - 文案 buildActivityText 收敛到 documents/activity；
 *   - 知识库更新计数 loadWikiUpdateCounts 来自 wiki/updates（与「自你上次来」同源）。
 */

import { prisma } from "@/lib/db";
import { parseProposalPayload, type WikiStructurePayload } from "@/lib/agent/proposals";
import { summarizeProposal } from "@/lib/agent/work-overview";
import { ACTIVE_TASK_STATUSES } from "@/lib/agent/task-status";
import { LOW_RISK_PROPOSAL_KINDS, type ProposalKind } from "@/lib/agent/types";
import { buildActivityText } from "@/lib/documents/activity";
import { loadWikiUpdateCounts } from "@/lib/wiki/updates";

import {
  buildNotificationFeed,
  NOTIFICATION_TASK_WINDOW_MS,
  type BuiltFeed,
  type FeedCollab,
  type FeedProposal,
  type FeedTask,
} from "./feed";
import { getNotificationCursors, setNotificationsCursor } from "./cursor";

const ACTOR_MISSING = "（用户已注销）";
const PROPOSAL_TAKE = 100;
const TASK_TAKE = 50;
const COLLAB_TAKE = 50;

const PROPOSAL_SELECT = {
  id: true,
  taskId: true,
  kind: true,
  targetDocId: true,
  payload: true,
  rationale: true,
  createdAt: true,
  status: true,
} as const;

const TASK_SELECT = {
  id: true,
  kind: true,
  status: true,
  goal: true,
  error: true,
  finishedAt: true,
} as const;

export async function loadNotificationFeed(userId: string): Promise<BuiltFeed> {
  const now = Date.now();
  const windowStart = new Date(now - NOTIFICATION_TASK_WINDOW_MS);

  const [cursors, proposalRows, taskRows, inFlight, activityRows] = await Promise.all([
    getNotificationCursors(userId),
    prisma.agentProposal.findMany({
      where: { ownerId: userId, status: "pending" },
      orderBy: { createdAt: "asc" },
      take: PROPOSAL_TAKE,
      select: PROPOSAL_SELECT,
    }),
    prisma.agentTask.findMany({
      where: {
        ownerId: userId,
        status: { in: ["done", "failed"] },
        supersededByTaskId: null,
        finishedAt: { gte: windowStart },
      },
      orderBy: { finishedAt: "desc" },
      take: TASK_TAKE,
      select: TASK_SELECT,
    }),
    prisma.agentTask.count({
      where: {
        ownerId: userId,
        status: { in: [...ACTIVE_TASK_STATUSES] },
        supersededByTaskId: null,
      },
    }),
    prisma.documentActivity.findMany({
      where: { targetId: userId },
      orderBy: { createdAt: "desc" },
      take: COLLAB_TAKE,
      select: {
        id: true,
        type: true,
        documentId: true,
        actorId: true,
        payload: true,
        readAt: true,
        createdAt: true,
      },
    }),
  ]);

  // 提案目标文档标题（summarizeProposal 需要）；wiki_structure 另收移动节点的标题。
  const structurePayloadByProposal = new Map<string, WikiStructurePayload>();
  const referencedDocIds = new Set<string>();
  for (const p of proposalRows) {
    if (p.targetDocId) referencedDocIds.add(p.targetDocId);
    if (p.kind !== "wiki_structure") continue;
    const payload = parseProposalPayload(p.kind, p.payload);
    if (!payload) continue;
    const structure = payload as WikiStructurePayload;
    structurePayloadByProposal.set(p.id, structure);
    for (const move of structure.moves) {
      referencedDocIds.add(move.documentId);
      if (move.parentId) referencedDocIds.add(move.parentId);
    }
    for (const create of structure.creates) {
      if (create.parentId) referencedDocIds.add(create.parentId);
    }
  }
  const proposalDocIds = [...referencedDocIds];
  const proposalDocs = proposalDocIds.length
    ? await prisma.document.findMany({
        where: { id: { in: proposalDocIds } },
        select: { id: true, title: true },
      })
    : [];
  const titleById = new Map(proposalDocs.map((d) => [d.id, d.title]));
  const docTitleOf = (id: string) => titleById.get(id);

  const pendingByTask = new Map<string, number>();
  for (const p of proposalRows) {
    pendingByTask.set(p.taskId, (pendingByTask.get(p.taskId) ?? 0) + 1);
  }

  const feedProposals: FeedProposal[] = proposalRows.map((p) => {
    const s = summarizeProposal(p, docTitleOf);
    const structure = structurePayloadByProposal.get(p.id);
    const details = structure
      ? [
          ...structure.moves.map((move) => {
            const moving = docTitleOf(move.documentId) ?? move.documentId;
            const parent = move.parentId ? (docTitleOf(move.parentId) ?? move.parentId) : "根目录";
            return `移动《${moving}》→ ${parent === "根目录" ? parent : `《${parent}》`}`;
          }),
          ...structure.creates.map((create) => {
            const parent = create.parentId ? (docTitleOf(create.parentId) ?? create.parentId) : null;
            return `新建索引《${create.title}》${parent ? `（挂在《${parent}》下）` : "（放到根目录）"}`;
          }),
        ]
      : undefined;
    return {
      id: p.id,
      taskId: p.taskId,
      kind: p.kind,
      kindLabel: s.kindLabel,
      title: s.title,
      detail: s.detail,
      rationale: p.rationale,
      createdAt: p.createdAt.getTime(),
      lowRisk: LOW_RISK_PROPOSAL_KINDS.includes(p.kind as ProposalKind),
      ...(details && details.length > 0 ? { details } : {}),
    };
  });

  const feedTasks: FeedTask[] = taskRows
    .map((t) => ({
      id: t.id,
      kind: t.kind,
      goal: t.goal ?? "",
      status: t.status as "done" | "failed",
      finishedAt: t.finishedAt ? t.finishedAt.getTime() : 0,
      error: t.error,
      pendingProposals: pendingByTask.get(t.id) ?? 0,
    }))
    .filter((t) => t.finishedAt > 0);

  // 协作：actor 名 + 文档标题批量解析（同 /api/activities）。
  const actorIds = [...new Set(activityRows.map((r) => r.actorId))];
  const collabDocIds = [...new Set(activityRows.map((r) => r.documentId))];
  const [actors, collabDocs] = await Promise.all([
    actorIds.length
      ? prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, name: true, email: true },
        })
      : Promise.resolve([]),
    collabDocIds.length
      ? prisma.document.findMany({
          where: { id: { in: collabDocIds } },
          select: { id: true, title: true },
        })
      : Promise.resolve([]),
  ]);
  const nameById = new Map(actors.map((u) => [u.id, u.name || u.email || ACTOR_MISSING]));
  const collabTitleById = new Map(collabDocs.map((d) => [d.id, d.title]));

  const feedCollabs: FeedCollab[] = activityRows.map((r) => {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(r.payload) as Record<string, unknown>;
    } catch {
      /* payload 损坏降级空对象，不让单行拖死列表 */
    }
    const docTitle =
      (typeof payload.docTitle === "string" && payload.docTitle) ||
      collabTitleById.get(r.documentId) ||
      "（文档已删除）";
    const actor = nameById.get(r.actorId) ?? ACTOR_MISSING;
    return {
      id: r.id,
      type: r.type,
      text: buildActivityText(r.type, actor, docTitle),
      documentId: r.documentId,
      createdAt: r.createdAt.getTime(),
      read: r.readAt !== null,
    };
  });

  const wikiCounts = await loadWikiUpdateCounts(userId, cursors.wikiSeenAt);

  return buildNotificationFeed({
    proposals: feedProposals,
    tasks: feedTasks,
    collabs: feedCollabs,
    tasksSeenAt: cursors.tasksSeenAt,
    wikiCounts,
    now,
    inFlight,
  });
}

/**
 * 打开/关闭铃铛时统一标已见：
 *   - 推进任务完成游标（窗口内的 done/failed 不再算"新"）；
 *   - 协作动态标已读（同 /api/activities 的 markAllRead 语义）。
 * 待签收提案不在此处清——它是 actionable，要留到被签收；
 * 知识库 `knowledge` 聚合项也不在此处清——与「自你上次来」共用 `wikiSeenAt`，
 * 打开「全部」推进游标即视为已读（拍板 #1/#2）。
 */
export async function markNotificationsSeen(userId: string): Promise<void> {
  await Promise.all([
    setNotificationsCursor(userId, Date.now()),
    prisma.documentActivity.updateMany({
      where: { targetId: userId, readAt: null },
      data: { readAt: new Date() },
    }),
  ]);
}
