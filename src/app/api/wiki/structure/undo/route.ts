import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { undoWikiBatch } from "@/lib/wiki/index-navigation";

/**
 * POST /api/wiki/structure/undo —— 按批次撤销导航变更
 * （索引树可视化维护与自动归位方案 §6.1）。
 *
 * body：`{ batchId: string }`
 *
 * 只允许撤销「最近一批且之后没有新变更」的操作；新建索引只有在正文仍为空时
 * 才能随批撤销。撤销本身写审计，不删除历史。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as { batchId?: unknown } | null;
  const batchId = typeof body?.batchId === "string" ? body.batchId.trim() : "";
  if (!batchId) return jsonError("缺少 batchId");

  const result = await undoWikiBatch({
    ownerId: user.id,
    batchId,
    actorId: user.id,
  });
  if (!result.ok) {
    const message =
      result.reason === "batch-missing"
        ? "找不到这批变更"
        : result.reason === "has-later-changes"
          ? "这批之后还有新的结构变更，不能撤销"
          : result.reason === "undo-batch"
            ? "撤销记录本身不能再撤销"
            : "新建的索引里已经有内容，撤销会删掉正文，已拒绝";
    return jsonError(message, result.reason === "batch-missing" ? 404 : 409);
  }
  return Response.json(result);
});
