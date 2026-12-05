import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { acceptProposal, ReviewError, type ProposalEdits } from "@/lib/agent/review";

/**
 * /api/agent/proposals/[id]/accept
 *
 * 应用一条提案（方案 §7）。stale 是合法结局（目标文档被删 / 撤权 / 目录没了），
 * 返回 200 + { status: "stale" }，UI 就地提示"目标已不可用"，不是错误。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  // 就地编辑后接受（B2）：body 可选携带 title / content；不传就是原样接受。
  const body = (await readJson(req)) as Partial<{
    title: unknown;
    content: unknown;
  }> | null;
  const edits: ProposalEdits = {};
  if (typeof body?.title === "string") edits.title = body.title.slice(0, 500);
  if (typeof body?.content === "string") edits.content = body.content.slice(0, 200_000);
  try {
    const outcome = await acceptProposal(id, user.id, edits);
    return Response.json(outcome);
  } catch (e) {
    if (e instanceof ReviewError) return jsonError(e.message, e.status);
    throw e;
  }
});
