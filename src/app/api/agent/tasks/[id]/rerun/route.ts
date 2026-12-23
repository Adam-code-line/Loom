import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { rerunTask } from "@/lib/agent/rerun";
import { ReviewError } from "@/lib/agent/review";

/**
 * /api/agent/tasks/[id]/rerun
 *
 * 重跑一条失败 / 已取消 / 已过期的任务：用同 kind / 目标 / 作用域 / 预算 / 模型
 * 新建一条任务，旧任务保持原终态并标记被新任务取代（不再计入待处理）。
 * 任务不依赖残留提案，失败任务也能直接重试。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  try {
    const outcome = await rerunTask(id, user.id);
    return Response.json(outcome);
  } catch (e) {
    if (e instanceof ReviewError) return jsonError(e.message, e.status);
    throw e;
  }
});
