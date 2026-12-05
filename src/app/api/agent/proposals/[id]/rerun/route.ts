import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { rerunTaskFromProposal } from "@/lib/agent/rerun";
import { ReviewError } from "@/lib/agent/review";

/**
 * /api/agent/proposals/[id]/rerun
 *
 * 基于一条（通常是 stale 的）提案重跑它的来源任务（B2）。
 * 用同 kind / 目标 / 作用域 / 预算 / 模型新建一个任务，旧提案保持 stale。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  try {
    const outcome = await rerunTaskFromProposal(id, user.id);
    return Response.json(outcome);
  } catch (e) {
    if (e instanceof ReviewError) return jsonError(e.message, e.status);
    throw e;
  }
});
