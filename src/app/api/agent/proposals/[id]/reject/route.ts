import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { rejectProposal, ReviewError } from "@/lib/agent/review";

/**
 * /api/agent/proposals/[id]/reject
 *
 * 拒绝一条提案。reason 可选，只用于事件归因（截断 120 字符，不落正文）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const body = (await readJson(req)) as Partial<{ reason: string }> | null;
  const reason = typeof body?.reason === "string" && body.reason.trim() ? body.reason : undefined;
  try {
    const outcome = await rejectProposal(id, user.id, reason);
    return Response.json(outcome);
  } catch (e) {
    if (e instanceof ReviewError) return jsonError(e.message, e.status);
    throw e;
  }
});
