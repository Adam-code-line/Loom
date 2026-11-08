import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";

/**
 * /api/documents/[id]/revisions/[revId]
 *
 *   GET  取某个版本的正文（点开历史条目时才拉，列表不带正文）
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; revId: string }> };

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id, revId } = await ctx.params;

  // document.ownerId 进条件：沿文档传导归属。
  const revision = await prisma.documentRevision.findFirst({
    where: { id: revId, documentId: id, document: { ownerId: user.id } },
    select: { id: true, note: true, content: true, createdAt: true },
  });
  if (!revision) return jsonError("版本不存在", 404);

  return Response.json({
    revision: {
      id: revision.id,
      note: revision.note,
      content: revision.content,
      createdAt: revision.createdAt.getTime(),
    },
  });
});
