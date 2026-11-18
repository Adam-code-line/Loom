import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { deleteUserPref, isValidPrefScope, upsertUserPref } from "@/lib/preferences/server";

/**
 * /api/prefs/[scope] —— 单条偏好写路径（块个性化定制方案 §12.5）。
 *
 *   PUT     { json: unknown } 整份覆盖 upsert（调用方传合并后的完整偏好体，
 *           字段级合并语义如 fill-missing 是调用方的职责）；version 自增。
 *   DELETE  清除该条。
 *
 * scope 白名单在 server.ts（appearance 或 block:<kind>），非法 400。
 * 写路径 last-write-wins（低频小数据，方案 §8 拍板）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ scope: string }> };

export const PUT = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { scope } = await ctx.params;
  if (!isValidPrefScope(scope)) return jsonError(`非法偏好 scope: ${scope}`, 400);

  const body = (await readJson(req)) as { json?: unknown } | null;
  if (body?.json === undefined) return jsonError("缺少 json 字段", 400);
  if (typeof body.json !== "object" || body.json === null || Array.isArray(body.json)) {
    return jsonError("json 字段必须是对象", 400);
  }

  const row = await upsertUserPref(user.id, scope, JSON.stringify(body.json));
  return Response.json({ scope: row.scope, version: row.version });
});

export const DELETE = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { scope } = await ctx.params;
  if (!isValidPrefScope(scope)) return jsonError(`非法偏好 scope: ${scope}`, 400);

  await deleteUserPref(user.id, scope);
  return Response.json({ ok: true });
});
