import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { unmergeTopic } from "@/lib/wiki/merge-topics";

/**
 * POST /api/wiki/topics/unmerge —— 撤销一次主题页合并（方案 §4.5-7）。
 *
 * body：`{ docId }`（被并页 = 当前的重定向页）
 * 清 `mergedIntoDocId` + 用版本快照恢复 canonical 的合并前正文（来源 / 标签不回滚）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FAILURE_STATUS = {
  not_found: 404,
  not_merged: 422,
  no_snapshot: 409,
} as const;

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as Partial<{ docId: string }> | null;
  const docId = typeof body?.docId === "string" ? body.docId.trim() : "";
  if (!docId) return jsonError("缺少 docId");

  const result = await unmergeTopic({ ownerId: user.id, docId, actorId: user.id });
  if (!result.ok) {
    return jsonError(result.message ?? "撤销合并失败", FAILURE_STATUS[result.reason ?? "not_found"]);
  }
  return Response.json({ ok: true, restoredDocId: result.restoredDocId });
});
