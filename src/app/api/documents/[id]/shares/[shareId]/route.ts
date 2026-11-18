import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";
import { notifyActivity } from "@/lib/documents/activity";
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
    select: { ownerId: true, title: true },
  });
  if (!doc || doc.ownerId !== user.id) return jsonError(`文档不存在：${id}`, 404);

  // 先取被撤对象再删（删了就没得通知了）。
  const share = await prisma.documentShare.findFirst({
    where: { id: shareId, documentId: id },
    select: { subjectType: true, subjectId: true },
  });

  const result = await prisma.documentShare.deleteMany({
    where: { id: shareId, documentId: id },
  });
  if (result.count === 0) return jsonError(`共享不存在：${shareId}`, 404);

  // 活动流（§5.2 写入点）：撤销通知只发 user 对象——team 授权从来不是对
  // 个人点的名，撤团队授权给每个成员发"被撤回"只会制造噪声。
  if (share?.subjectType === "user") {
    await notifyActivity({
      type: "revoke",
      documentId: id,
      actorId: user.id,
      targetId: share.subjectId,
      payload: { docTitle: doc.title },
    });
  }
  return Response.json({ ok: true });
});
