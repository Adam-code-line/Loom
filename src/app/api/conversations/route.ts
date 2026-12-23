import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { buildConversationTaskSummaries } from "@/lib/agent/conversation-summary";
import { IN_FLIGHT_TASK_STATUSES } from "@/lib/agent/task-status";
import { isConversationKind, type ConversationKind } from "@/lib/chat/types";

/**
 * GET  /api/conversations  会话列表（对话左栏用），按最近活跃倒序。
 * POST /api/conversations  新建会话。
 *
 * 列表支持 `?kind=chat|task` 筛选，并附带会话关联任务的摘要（左栏状态 / 置顶）：
 *   - 视图只取最近 100 条（混合列表），`truncated` 诚实标出是否还有更早的；
 *   - **运行中的任务会话必须始终可见**：按 kind 排序可能被截掉，单独补回。
 * 会话在这里"先建后用"：/c/new 会先 POST 拿到一个真实 id 再跳转到 /c/<id>，
 * 这样刷新、分享、后退都能还原到同一段对话，而不是每次进入都是一张白纸。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LIST_LIMIT = 100;

function conversationKindOf(raw: string): ConversationKind {
  return isConversationKind(raw) ? raw : "chat";
}

/** 列表查询共用同一组 include（顶部窗口与补回的运行中会话形状一致）。 */
function listInclude() {
  return {
    _count: { select: { messages: true } },
    // 列表只需要"最后一条消息是什么"来做摘要，不必把整段对话捞出来。
    messages: {
      orderBy: { createdAt: "desc" as const },
      take: 1,
      select: { content: true, role: true },
    },
  };
}

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const url = new URL(req.url);
  const kindParam = url.searchParams.get("kind");
  const kindFilter: ConversationKind | null = isConversationKind(kindParam) ? kindParam : null;

  const where = {
    ownerId: user.id,
    ...(kindFilter ? { kind: kindFilter } : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.conversation.findMany({
      // 归属过滤：只看自己的会话（上线前准备方案 §1.3）
      where,
      orderBy: { updatedAt: "desc" },
      take: LIST_LIMIT,
      include: listInclude(),
    }),
    prisma.conversation.count({ where }),
  ]);

  // 运行中的任务会话可能因会话 updatedAt 较旧被挤出最近 100 条，单独补回
  // （§7.2-17：列表上限的截断不能吞掉仍在进行的工作）。
  const activeTaskRows =
    kindFilter === "chat"
      ? []
      : await prisma.agentTask.findMany({
          where: {
            ownerId: user.id,
            status: { in: [...IN_FLIGHT_TASK_STATUSES] },
            conversationId: { not: null },
          },
          orderBy: { createdAt: "desc" },
          select: { conversationId: true },
        });
  const seenIds = new Set(rows.map((row) => row.id));
  const missingIds = [
    ...new Set(
      activeTaskRows
        .map((task) => task.conversationId)
        .filter((id): id is string => typeof id === "string" && !seenIds.has(id)),
    ),
  ];
  const extraRows =
    missingIds.length > 0
      ? await prisma.conversation.findMany({
          where: {
            ownerId: user.id,
            id: { in: missingIds },
            ...(kindFilter ? { kind: kindFilter } : {}),
          },
          orderBy: { updatedAt: "desc" },
          include: listInclude(),
        })
      : [];
  const mergedRows = [...extraRows, ...rows].sort(
    (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
  );

  // 关联任务摘要：一次查齐任务行 + pending 提案计数，纯函数挑每会话一条。
  const conversationIds = mergedRows.map((row) => row.id);
  const taskRows =
    conversationIds.length > 0
      ? await prisma.agentTask.findMany({
          where: {
          ownerId: user.id,
          conversationId: { in: conversationIds },
          // 已被重跑取代的旧任务不参与会话摘要挑选，避免旧失败状态盖过新任务。
          supersededByTaskId: null,
        },
          orderBy: { createdAt: "desc" },
          select: { id: true, kind: true, status: true, conversationId: true, createdAt: true },
        })
      : [];
  const pendingGroups =
    taskRows.length > 0
      ? await prisma.agentProposal.groupBy({
          by: ["taskId"],
          where: {
            ownerId: user.id,
            taskId: { in: taskRows.map((task) => task.id) },
            status: "pending",
          },
          _count: { _all: true },
        })
      : [];
  const pendingByTask = new Map(pendingGroups.map((group) => [group.taskId, group._count._all]));
  const taskSummaries = buildConversationTaskSummaries(
    taskRows.map((task) => ({
      id: task.id,
      kind: task.kind,
      status: task.status,
      conversationId: task.conversationId,
      createdAt: task.createdAt.getTime(),
    })),
    pendingByTask,
  );

  return Response.json({
    conversations: mergedRows.map((row) => ({
      id: row.id,
      title: row.title,
      providerId: row.providerId,
      modelId: row.modelId,
      createdAt: row.createdAt.getTime(),
      updatedAt: row.updatedAt.getTime(),
      messageCount: row._count.messages,
      preview: row.messages[0]?.content.slice(0, 120) ?? "",
      kind: conversationKindOf(row.kind),
      task: taskSummaries.get(row.id) ?? null,
    })),
    truncated: total > rows.length,
  });
});

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = await readJson(req);
  const params = (body ?? {}) as Partial<{
    providerId: string;
    modelId: string;
    title: string;
  }>;

  if (!params.providerId || !params.modelId) {
    return jsonError("缺少必要字段：providerId / modelId");
  }

  const row = await prisma.conversation.create({
    data: {
      providerId: params.providerId,
      modelId: params.modelId,
      title: params.title?.trim() || "新对话",
      ownerId: user.id,
    },
  });

  return Response.json(
    {
      conversation: {
        id: row.id,
        title: row.title,
        providerId: row.providerId,
        modelId: row.modelId,
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
      },
    },
    { status: 201 },
  );
});
