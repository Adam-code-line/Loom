import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { prisma } from "@/lib/db";
import { outputDeliverableDocId, outputPartialReason, parseJsonObject } from "@/lib/agent/types";

/**
 * GET /api/agent/tasks/[id]/status?after=<ordinal>&limit=<n>
 *
 * 对话任务工作卡（B2 → P2）的轻量状态接口：
 *   - 只返回卡片需要的状态、摘要、提案计数与步骤事件；
 *   - 不把提案正文、预算、工具入参带出去（提案按需走 `/proposals`）；
 *   - `after` 游标用于增量拉取新事件；不带时返回最近 N 条（默认 20，上限 50）。
 * 轮询方是消息里的任务卡，因此必须便宜、可高频调用。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_EVENT_LIMIT = 20;
const MAX_EVENT_LIMIT = 50;

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;

  const url = new URL(req.url);
  const afterParam = url.searchParams.get("after");
  const after = afterParam && /^\d+$/.test(afterParam) ? Number(afterParam) : null;
  const limitParam = Number(url.searchParams.get("limit") ?? "");
  const limit =
    Number.isInteger(limitParam) && limitParam > 0
      ? Math.min(limitParam, MAX_EVENT_LIMIT)
      : DEFAULT_EVENT_LIMIT;

  const task = await prisma.agentTask.findFirst({
    where: { id, ownerId: user.id },
    select: {
      id: true,
      kind: true,
      goal: true,
      status: true,
      error: true,
      output: true,
      // 已被重跑取代的旧任务：卡片据此显示「已重试」并指向新任务，不再给重跑按钮。
      supersededByTaskId: true,
      createdAt: true,
      updatedAt: true,
      finishedAt: true,
    },
  });
  if (!task) return jsonError(`任务不存在：${id}`, 404);

  const eventSelect = { ordinal: true, type: true, summary: true } as const;
  const [total, pending, events] = await Promise.all([
    prisma.agentProposal.count({ where: { taskId: id } }),
    prisma.agentProposal.count({ where: { taskId: id, status: "pending" } }),
    after !== null
      ? prisma.agentTaskEvent.findMany({
          where: { taskId: id, ordinal: { gt: after } },
          orderBy: { ordinal: "asc" },
          take: limit,
          select: eventSelect,
        })
      : prisma.agentTaskEvent
          .findMany({
            where: { taskId: id },
            orderBy: { ordinal: "desc" },
            take: limit,
            select: eventSelect,
          })
          .then((rows) => rows.reverse()),
  ]);

  const output = parseJsonObject(task.output);
  const summary = typeof output.summary === "string" ? output.summary : null;

  return Response.json(
    {
      task: {
        id: task.id,
        kind: task.kind,
        goal: task.goal,
        status: task.status,
        error: task.error,
        summary,
        deliverableDocId: outputDeliverableDocId(output),
        partialReason: outputPartialReason(output),
        supersededByTaskId: task.supersededByTaskId,
        createdAt: task.createdAt.getTime(),
        updatedAt: task.updatedAt.getTime(),
        finishedAt: task.finishedAt?.getTime() ?? null,
        proposals: { total, pending },
        events,
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
});
