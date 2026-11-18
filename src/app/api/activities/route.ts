import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";

/**
 * /api/activities —— 我的协作活动流（团队协作方案 §5.2，P1 批次③）。
 *
 *   GET   target = 我 的最近 50 条 + 未读数（readAt 为空的行数，封顶 99 防徽标溢出）
 *   POST  { markAllRead: true } 全部标已读——点开铃铛即读，不做逐条已读
 *         （活动流是"看看发生了什么"，不是待办清单）。
 *
 * 拉取而非推送：客户端 TanStack Query 60s 轮询（§5.2 定案，不上 websocket）。
 * actor 名与文档标题服务端解析好再下发——前端不做 id 猜谜；payload 是
 * 写入点塞的 JSON（excerpt / docTitle / role 等），原样透传。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACTOR_MISSING = "（用户已注销）";

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);

  const rows = await prisma.documentActivity.findMany({
    where: { targetId: user.id },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      type: true,
      documentId: true,
      actorId: true,
      payload: true,
      readAt: true,
      createdAt: true,
    },
  });

  // 未读数与列表解耦：列表截 50 条之后的新活动也计入徽标（封顶防溢出）。
  const unreadCount = await prisma.documentActivity.count({
    where: { targetId: user.id, readAt: null },
  });

  // actor 名 + 文档标题批量解析（activity 表按 §3.3 不建外键关系）。
  const actorIds = [...new Set(rows.map((r) => r.actorId))];
  const docIds = [...new Set(rows.map((r) => r.documentId))];
  const [actors, docs] = await Promise.all([
    actorIds.length
      ? prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, name: true, email: true },
        })
      : Promise.resolve([]),
    docIds.length
      ? prisma.document.findMany({
          where: { id: { in: docIds } },
          select: { id: true, title: true },
        })
      : Promise.resolve([]),
  ]);
  const nameById = new Map(actors.map((u) => [u.id, u.name || u.email || ACTOR_MISSING]));
  const titleById = new Map(docs.map((d) => [d.id, d.title]));

  return Response.json({
    unreadCount: Math.min(unreadCount, 99),
    activities: rows.map((r) => {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(r.payload) as Record<string, unknown>;
      } catch {
        /* payload 列损坏时按空对象降级，不让单行拖死整个列表 */
      }
      return {
        id: r.id,
        type: r.type,
        documentId: r.documentId,
        actor: nameById.get(r.actorId) ?? ACTOR_MISSING,
        docTitle: payload.docTitle ?? titleById.get(r.documentId) ?? "（文档已删除）",
        payload,
        read: r.readAt !== null,
        createdAt: r.createdAt.getTime(),
      };
    }),
  });
});

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await req.json().catch(() => ({}))) as { markAllRead?: boolean } | null;
  if (!body?.markAllRead) return jsonError("缺少 markAllRead");

  await prisma.documentActivity.updateMany({
    where: { targetId: user.id, readAt: null },
    data: { readAt: new Date() },
  });
  return Response.json({ ok: true });
});
