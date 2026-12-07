import { jsonError, route } from "@/lib/api";
import { revokeMcpToken } from "@/lib/mcp/tokens";
import { requireUser } from "@/lib/session";

/**
 * /api/mcp/tokens/[id] —— 撤销令牌。
 *
 * 只做软撤销（revokedAt），保留审计线索；越权/不存在统一 404。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const DELETE = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const revoked = await revokeMcpToken(user.id, id);
  if (!revoked) return jsonError("令牌不存在或已撤销", 404);
  return Response.json({ ok: true });
});
