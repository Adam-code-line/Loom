import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { notifyActivity } from "@/lib/documents/activity";
import { requireUser } from "@/lib/session";

/**
 * PATCH /api/documents/[id]/comments/[commentId] —— 标记/取消 resolved。
 *
 * 方案 §5.1：resolved 是 owner 与 edit 档的权力（评了不改 content，
 * 关掉一条旁注是整理动作）。改动顺手发 resolve 活动给评论作者。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; commentId: string }> };

export const PATCH = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id, commentId } = await ctx.params;
  const body = (await readJson(req)) as Partial<{ resolved: boolean }> | null;

  const vis = await loadVisibility(user.id);
  const doc = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis, "edit") },
    select: { id: true },
  });
  if (!doc) return jsonError(`文档不存在：${id}`, 404);

  const comment = await prisma.documentComment.findUnique({
    where: { id: commentId },
    select: { id: true, documentId: true, authorId: true, resolved: true },
  });
  if (!comment || comment.documentId !== id) {
    return jsonError(`评论不存在：${commentId}`, 404);
  }

  const resolved = Boolean(body?.resolved);
  await prisma.documentComment.update({
    where: { id: commentId },
    data: { resolved },
  });

  // 状态翻转才算事件（重复点同一状态不发）。
  if (resolved !== comment.resolved) {
    await notifyActivity({
      type: "resolve",
      documentId: id,
      actorId: user.id,
      targetId: comment.authorId,
      payload: { commentId, resolved },
    });
  }

  return Response.json({ ok: true });
});
