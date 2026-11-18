import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";

/**
 * DELETE /api/documents/[id]/shares/[shareId] —— 撤共享（**仅 owner**，§4.3）。
 *
 * 撤销立即生效：谓词在每条读路径上实时求值，撤完的那一刻起
 * 接收者的详情/检索/注入全部不可见（验收口径 §九-P0-③）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; shareId: string }> };

export const DELETE = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id, shareId } = await ctx.params;

  const doc = await prisma.document.findUnique({
    where: { id },
    select: { ownerId: true },
  });
  if (!doc || doc.ownerId !== user.id) return jsonError(`文档不存在：${id}`, 404);

  const result = await prisma.documentShare.deleteMany({
    where: { id: shareId, documentId: id },
  });
  if (result.count === 0) return jsonError(`共享不存在：${shareId}`, 404);
  return Response.json({ ok: true });
});
