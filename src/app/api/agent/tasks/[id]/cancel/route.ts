import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { prisma } from "@/lib/db";
import {
  cancelRunningTask,
  requestTaskCancel,
  transitionTask,
} from "@/lib/agent/task-machine";
import { logEvent } from "@/lib/observability";

/**
 * /api/agent/tasks/[id]/cancel
 *
 * 三种状态三种处理（批 3：协作式取消）：
 *   - queued：直接置 canceled（还没开跑，没有副作用）；
 *   - running：只写 cancelRequestedAt 标记，由 runner 在下一步之前自行退出并写终态
 *     （已产提案保留）。不硬杀——硬杀会让任务行与 worker 手里的活脱节；
 *   - awaiting_review：直接置 canceled，提案保留（用户只是不想再看到这条任务）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;

  const canceled = await transitionTask({
    taskId: id,
    from: ["queued", "awaiting_review"],
    to: "canceled",
    where: { ownerId: user.id },
    taskEvent: "已取消",
  });
  if (canceled) {
    logEvent("agent.task.canceled", { taskId: id.slice(0, 8), phase: "queued_or_review" });
    return Response.json({ ok: true });
  }

  // running：协作式取消（标记 → runner 一步内退出）。
  if (await requestTaskCancel(id, user.id)) {
    logEvent("agent.task.cancel_requested", { taskId: id.slice(0, 8) });
    return Response.json({ ok: true, canceling: true });
  }

  // 竞态：标记刚写入任务就进了终态 / 或标记已存在。再做一次直接收口。
  if (await cancelRunningTask(id)) {
    return Response.json({ ok: true });
  }

  const task = await prisma.agentTask.findFirst({
    where: { id, ownerId: user.id },
    select: { status: true },
  });
  if (!task) return jsonError(`任务不存在：${id}`, 404);
  return jsonError(`当前状态不可取消：${task.status}`, 409);
});
