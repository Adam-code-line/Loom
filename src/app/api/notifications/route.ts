import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";

import { loadNotificationFeed, markNotificationsSeen } from "@/lib/notifications/load";

/**
 * /api/notifications —— 统一通知中心（.trae/documents/通知中心与任务台轻量化_plan.md）。
 *
 *   GET   返回合并 feed：待签收提案 + 最近任务完成/失败 + 协作动态，
 *         以及未读数与在途任务数（客户端据此决定轮询频率）。
 *   POST  { markSeen: true } 标已见：推进任务游标 + 协作标已读（待签收提案保留）。
 *
 * 拉取而非推送，客户端 TanStack Query 轮询（空闲 60s / 在途 15s）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const feed = await loadNotificationFeed(user.id);
  return Response.json(feed);
});

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as { markSeen?: unknown } | null;
  if (body?.markSeen !== true) return jsonError("缺少 markSeen");
  await markNotificationsSeen(user.id);
  return Response.json({ ok: true });
});
