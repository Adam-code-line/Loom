import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { freezeInlineAttachments } from "@/lib/documents/image-externalize";
import { requireUser } from "@/lib/session";
import { newShareId } from "@/lib/db-mappers";
import { snapshotDocument } from "@/lib/documents/revisions";
import { freezeBlockPrefsJson } from "@/lib/preferences/server";

/**
 * POST /api/documents/[id]/publish
 *
 * 发布成只读分享页。
 *
 * 1. **快照冻结**：写的是 `DocSnapshot`，分享页读它，不 join `Document`。
 *    作者之后继续改稿，已发出的链接看到的仍是发布那一刻的版本。
 * 2. **重复发布复用同一个 shareId**：链接可能已经被收藏/转发，
 *    换 id 等于让旧链接静默失效；第二次发布是"就地更新快照"。
 *
 * 额外做一件事：发布时顺手存一条版本（note="发布"），
 * 这样"我发出去的是哪一版"在历史里看得到。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;

  // 发布 = 写动作：edit 权限或 owner（团队协作 §4.3）。
  const vis = await loadVisibility(user.id);
  const doc = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis, "edit") },
    select: { id: true, title: true, content: true, blocks: true, shareId: true },
  });
  if (!doc) return jsonError(`文档不存在：${id}`, 404);

  const shareId = doc.shareId ?? newShareId();
  const publishedAt = new Date();

  // 快照冻结偏好（§6，期⑤）：冻结发布者的块偏好。
  const frozenPrefs = await freezeBlockPrefsJson(user.id);

  await prisma.$transaction([
    prisma.docSnapshot.upsert({
      where: { shareId },
      create: {
        shareId,
        documentId: doc.id,
        title: doc.title,
        content: doc.content,
        blocks: doc.blocks,
        prefs: frozenPrefs,
      },
      update: {
        title: doc.title,
        content: doc.content,
        blocks: doc.blocks,
        prefs: frozenPrefs,
      },
    }),
    prisma.document.update({
      where: { id: doc.id },
      data: { shareId, publishedAt },
    }),
  ]);

  await snapshotDocument(doc.id, "发布", user.id);

  // 分享引用冻结（P3）：正文引用的附件打 frozenAt，巡检与清理永不删这些文件——
  // "分享出去的东西"从此有显式事实记录，不再只靠快照的活引用。
  await freezeInlineAttachments(doc.content, { ownerId: user.id });

  return Response.json({
    shareId,
    url: `/p/${shareId}`,
    publishedAt: publishedAt.getTime(),
  });
});
