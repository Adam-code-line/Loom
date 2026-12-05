import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { requireUser } from "@/lib/session";

/**
 * POST /api/documents/[id]/comments/read —— 评论已读游标（C2）。
 *
 * 打开评论栏时由前端节流上报，写入"我看到此刻为止"。未读由 GET 评论流
 * 用 `lastReadAt` 计算（见 comments/route.ts），这里只负责推进游标。
 * 权限与读评论一致（view 档）：能看评论就能标记看过。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const vis = await loadVisibility(user.id);
  const doc = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis) },
    select: { id: true },
  });
  if (!doc) return jsonError(`文档不存在：${id}`, 404);

  const now = new Date();
  await prisma.documentReadState.upsert({
    where: { documentId_userId: { documentId: id, userId: user.id } },
    create: { documentId: id, userId: user.id, lastReadAt: now },
    update: { lastReadAt: now },
  });
  return Response.json({ ok: true, lastReadAt: now.getTime() });
});
