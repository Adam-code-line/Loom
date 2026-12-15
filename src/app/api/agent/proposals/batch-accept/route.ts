import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { batchAcceptProposals, ReviewError } from "@/lib/agent/review";

/**
 * /api/agent/proposals/batch-accept
 *
 * 批量接受（只限低风险：标签 / 移动 / 相关主题，方案 §7.2）。逐条返回结果，
 * 单条失败不影响其它条（stale 是合法结局）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as Partial<{ ids: unknown }> | null;
  if (!Array.isArray(body?.ids)) {
    return Response.json({ error: "ids 必须是提案 id 数组" }, { status: 422 });
  }
  try {
    const results = await batchAcceptProposals(
      body.ids.filter((id): id is string => typeof id === "string"),
      user.id,
    );
    return Response.json({ results });
  } catch (e) {
    if (e instanceof ReviewError) return jsonError(e.message, e.status);
    throw e;
  }
});
