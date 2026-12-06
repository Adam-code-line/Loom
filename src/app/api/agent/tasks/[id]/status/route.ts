import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { prisma } from "@/lib/db";

/**
 * GET /api/agent/tasks/[id]/status
 *
 * 对话任务卡（B2）的轻量状态接口：只返回卡片需要的几个数，
 * 不把提案正文、预算、工具事件带出去。轮询方是消息里的任务卡，
 * 因此必须便宜、可高频调用。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;

  const task = await prisma.agentTask.findFirst({
    where: { id, ownerId: user.id },
    select: {
      id: true,
      kind: true,
      goal: true,
      status: true,
      error: true,
      createdAt: true,
      updatedAt: true,
      finishedAt: true,
    },
  });
  if (!task) return jsonError(`任务不存在：${id}`, 404);

  const [total, pending] = await Promise.all([
    prisma.agentProposal.count({ where: { taskId: id } }),
    prisma.agentProposal.count({ where: { taskId: id, status: "pending" } }),
  ]);

  return Response.json(
    {
      task: {
        ...task,
        createdAt: task.createdAt.getTime(),
        updatedAt: task.updatedAt.getTime(),
        finishedAt: task.finishedAt?.getTime() ?? null,
        proposals: { total, pending },
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
});
