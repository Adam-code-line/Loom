import { route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { setWikiSeenAt } from "@/lib/notifications/cursor";

/**
 * POST /api/wiki/updates/seen —— 推进知识回流游标 `wikiSeenAt`（F1 拍板 #1 / #2）。
 *
 * 知识库首页「全部」默认视图挂载后调用：打开「全部」即已读。
 * 与 `tasksSeenAt` 共用 UserPref(scope=notifications) 同一格、合并写；
 * 单调不减；读写失败只打事件不抛错（`cursor.ts` 内部处理）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const wikiSeenAt = Date.now();
  await setWikiSeenAt(user.id, wikiSeenAt);
  return Response.json({ ok: true, wikiSeenAt });
});
