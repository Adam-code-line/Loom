import { readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { ensureIndexPage } from "@/lib/wiki/ensure-index";

/**
 * POST /api/wiki/index/rebuild —— 手动重建知识库索引页（Wiki 能力补强 P1-1）。
 *
 * body 可带 `{ force: true }`：用于「恢复自动维护」——索引页被人工编辑后
 * 默认冻结（不再覆盖），用户显式恢复时才强制重建。
 *
 * 返回 ensureIndexPage 的结果（created / updated / unchanged / frozen / empty）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as { force?: boolean } | null;
  const result = await ensureIndexPage(user.id, { force: body?.force === true });
  return Response.json(result);
});
