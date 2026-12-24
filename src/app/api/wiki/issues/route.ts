import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import {
  loadWikiIssues,
  setWikiIssueStatus,
} from "@/lib/wiki/issues";
import { isWikiIssueStatus, isWikiIssueTier } from "@/lib/wiki/issues-pure";

/**
 * /api/wiki/issues
 *
 *   GET   ?status=open&tier=L1  体检问题清单（默认只看待处理）
 *   PATCH { id, status, reason? } 显式改状态（忽略必须写原因）
 *
 * 状态迁移只走 `setWikiIssueStatus`（唯一入口）；这里不改文档、不产提案。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const url = new URL(req.url);
  const rawStatus = url.searchParams.get("status") ?? "open";
  const rawTier = url.searchParams.get("tier");
  if (!isWikiIssueStatus(rawStatus)) return jsonError("未知的问题状态", 422);
  if (rawTier !== null && !isWikiIssueTier(rawTier)) return jsonError("未知的问题档位", 422);

  const bundle = await loadWikiIssues(user.id, {
    status: rawStatus,
    ...(rawTier ? { tier: rawTier } : {}),
  });
  return Response.json(bundle);
});

export const PATCH = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as Partial<{
    id: string;
    status: string;
    reason: string;
  }> | null;

  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (!id) return jsonError("缺少问题 id", 422);
  if (!isWikiIssueStatus(body?.status)) return jsonError("未知的问题状态", 422);

  const result = await setWikiIssueStatus({
    ownerId: user.id,
    id,
    status: body.status,
    reason: typeof body?.reason === "string" ? body.reason : undefined,
    actorId: user.id,
  });
  if (!result.ok) {
    const status = result.reason === "not_found" ? 404 : 422;
    return jsonError(result.message, status);
  }
  return Response.json({ ok: true, status: result.status });
});
