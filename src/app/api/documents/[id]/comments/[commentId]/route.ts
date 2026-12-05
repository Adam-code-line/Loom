import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { notifyActivity } from "@/lib/documents/activity";
import { requireUser } from "@/lib/session";

/**
 * /api/documents/[id]/comments/[commentId]
 *
 *   PATCH   { resolved } 标记/取消 resolved（owner 与 edit 档）
 *           { body }     编辑自己的评论（作者本人）
 *   DELETE  删除自己的评论（作者本人；回复随父评论级联删除）
 *
 * 权限口径（§5.1 + 本轮 P1）：resolved 是整理动作，走 edit 档；
 * 编辑/删除只属于作者本人——owner 也不能改别人说的话。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BODY_MAX = 2000;

type Ctx = { params: Promise<{ id: string; commentId: string }> };

export const PATCH = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id, commentId } = await ctx.params;
  const payload = (await readJson(req)) as Partial<{ resolved: boolean; body: string }> | null;

  // 先过文档可见性：看不见文档的人无从操作它的旁注。
  const vis = await loadVisibility(user.id);
  const doc = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis) },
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

  const hasBody = typeof payload?.body === "string";
  const hasResolved = typeof payload?.resolved === "boolean";
  if (!hasBody && !hasResolved) return jsonError("没有可更新的字段");

  const data: { body?: string; resolved?: boolean } = {};

  if (hasBody) {
    if (comment.authorId !== user.id) return jsonError("只能编辑自己的评论", 403);
    const text = payload!.body!.trim();
    if (!text) return jsonError("评论内容不能为空");
    if (text.length > BODY_MAX) return jsonError(`评论最长 ${BODY_MAX} 字`);
    data.body = text;
  }

  if (hasResolved) {
    // resolved 是 owner / edit 档的整理权（与历史口径一致）。
    const editable = await prisma.document.findFirst({
      where: { id, ...docVisibleWhere(vis, "edit") },
      select: { id: true },
    });
    if (!editable) return jsonError(`文档不存在：${id}`, 404);
    data.resolved = Boolean(payload?.resolved);
  }

  await prisma.documentComment.update({ where: { id: commentId }, data });

  // 状态翻转才算事件（重复点同一状态不发；编辑正文不产生活动）。
  if (hasResolved && data.resolved !== comment.resolved) {
    await notifyActivity({
      type: "resolve",
      documentId: id,
      actorId: user.id,
      targetId: comment.authorId,
      payload: { commentId, resolved: data.resolved },
    });
  }

  return Response.json({ ok: true, comment: { id: commentId, ...data } });
});

export const DELETE = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id, commentId } = await ctx.params;

  const vis = await loadVisibility(user.id);
  const doc = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis) },
    select: { id: true },
  });
  if (!doc) return jsonError(`文档不存在：${id}`, 404);

  const comment = await prisma.documentComment.findUnique({
    where: { id: commentId },
    select: { id: true, documentId: true, authorId: true },
  });
  if (!comment || comment.documentId !== id) {
    return jsonError(`评论不存在：${commentId}`, 404);
  }
  if (comment.authorId !== user.id) return jsonError("只能删除自己的评论", 403);

  await prisma.documentComment.delete({ where: { id: commentId } });
  return Response.json({ ok: true });
});
