import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { rejectProposal, ReviewError } from "@/lib/agent/review";
import { isRejectReason } from "@/lib/agent/types";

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
  const body = (await readJson(req)) as Partial<{ reason: unknown; note: unknown }> | null;
  // 结构化原因（B2）：只接受固定枚举；非法值直接 422，避免脏数据混进统计。
  if (body?.reason !== undefined && !isRejectReason(body.reason)) {
    return Response.json({ error: "未知的拒绝原因" }, { status: 422 });
  }
  const note = typeof body?.note === "string" && body.note.trim() ? body.note : undefined;
  try {
    const outcome = await rejectProposal(id, user.id, {
      reason: isRejectReason(body?.reason) ? body.reason : undefined,
      note,
    });
    return Response.json(outcome);
  } catch (e) {
    if (e instanceof ReviewError) return jsonError(e.message, e.status);
    throw e;
  }
});
