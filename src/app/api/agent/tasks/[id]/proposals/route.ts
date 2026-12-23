import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { prisma } from "@/lib/db";
import { loadPendingProposalViewsForTask } from "@/lib/agent/proposal-views.server";

/**
 * GET /api/agent/tasks/[id]/proposals
 *
 * 对话任务工作卡（P2）的提案视图接口：只返回该任务**待签收**提案，
 * 形状与工作台 / 任务详情共用（`PendingProposalView`），供卡片内嵌审阅。
 * 提案正文按需拉取，不跟着状态轮询走。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;

  const task = await prisma.agentTask.findFirst({
    where: { id, ownerId: user.id },
    select: { id: true },
  });
  if (!task) return jsonError(`任务不存在：${id}`, 404);

  const proposals = await loadPendingProposalViewsForTask({
    ownerId: user.id,
    taskId: id,
  });

  return Response.json(
    { proposals },
    { headers: { "Cache-Control": "no-store" } },
  );
});
