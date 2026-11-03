import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";

/**
 * /api/documents/[id]/revisions/[revId]
 *
 *   GET  取某个版本的正文（点开历史条目时才拉，列表不带正文）
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; revId: string }> };

export const GET = route(async (_req: Request, ctx: Ctx): Promise<Response> => {
  const { id, revId } = await ctx.params;

  const revision = await prisma.documentRevision.findFirst({
    where: { id: revId, documentId: id },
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
