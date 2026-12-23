import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { prisma } from "@/lib/db";
import { appendTaskEvent } from "@/lib/agent/queue";
import { logEvent } from "@/lib/observability";

/**
 * /api/agent/tasks/[id]/cancel
 *
 * 只撤 queued：running 的任务有租约与终态写入，硬杀会让"任务行"与"worker 手里的活"
 * 脱节；真要停，等它超时被租约回收（方案 §5.2），这里不提供不诚实的"立即停"。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;

  const done = await prisma.agentTask.updateMany({
    where: { id, ownerId: user.id, status: "queued" },
    data: { status: "canceled", finishedAt: new Date() },
  });
  if (done.count === 1) {
    logEvent("agent.task.canceled", { taskId: id.slice(0, 8) });
    await appendTaskEvent(id, "finish", "已取消");
    return Response.json({ ok: true });
  }

  const task = await prisma.agentTask.findFirst({
    where: { id, ownerId: user.id },
    select: { status: true },
  });
  if (!task) return jsonError(`任务不存在：${id}`, 404);
  return jsonError(`只能取消排队中的任务（当前状态：${task.status}）`, 409);
});
