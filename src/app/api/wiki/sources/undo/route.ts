import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { removeAutoSourceDocId } from "@/lib/wiki/sources";

/**
 * POST /api/wiki/sources/undo —— 撤销一条自动并入（主流程审查 M11）。
 *
 * body：`{ topicId, sourceDocId }`
 *
 * 只认 `autoSourceDocIds` 名册里的 id（标签唯一命中后自动补入的来源）；
 * 人工编译 / 提案签收写入的来源不在此列，返回 409。撤销 = 两列同步移除，
 * 不阻止下一次自动整理再次并入（标签仍唯一匹配时）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as { topicId?: unknown; sourceDocId?: unknown } | null;
  const topicId = typeof body?.topicId === "string" ? body.topicId.trim() : "";
  const sourceDocId = typeof body?.sourceDocId === "string" ? body.sourceDocId.trim() : "";
  if (!topicId || !sourceDocId) return jsonError("缺少 topicId 或 sourceDocId");

  const removed = await removeAutoSourceDocId(user.id, topicId, sourceDocId);
  if (!removed) {
    return jsonError("这不是可撤销的自动并入来源（可能已被改动）", 409);
  }
  return Response.json({ ok: true });
});
