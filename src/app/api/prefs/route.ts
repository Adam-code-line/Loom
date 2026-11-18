import { route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { getUserPrefs } from "@/lib/preferences/server";

/**
 * /api/prefs —— 用户偏好（块个性化定制方案 §12.5）。
 *
 *   GET  全量下发该用户的所有偏好（登录后 zustand store hydrate 用，一次拿齐）；
 *   写路径在 /api/prefs/[scope]（PUT upsert / DELETE 清除）。
 *
 * scope 是 "appearance" 或 "block:<kind>"；json 是偏好体字符串原样透传
 * （结构校验在消费方——appearance 校色板、块偏好按 kind 对 editSchema 面，
 * 坏 json 按"没有该偏好"降级，不拖死整个响应）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);

  const rows = await getUserPrefs(user.id);
  const prefs: Record<string, unknown> = {};
  for (const r of rows) {
    try {
      prefs[r.scope] = JSON.parse(r.json);
    } catch {
      /* 单条坏 json 降级为"没有"，其余照常下发 */
    }
  }
  return Response.json({ prefs });
});
