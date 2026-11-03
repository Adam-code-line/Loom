import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { MANUAL_NOTE, snapshotDocument } from "@/lib/documents/revisions";

/**
 * /api/documents/[id]/revisions
 *
 *   GET   版本列表（不带正文，只给时间 / 备注 / 字数）
 *   POST  手动存一个版本（`{ note? }`，默认"手动版本"）
 *
 * 列表不带正文：一屏最多 30 条，每条可能几十 KB，全下发没有必要；
 * 点开某一条再去取（`/revisions/[revId]`）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (_req: Request, ctx: Ctx): Promise<Response> => {
  const { id } = await ctx.params;

  const doc = await prisma.document.findUnique({ where: { id }, select: { id: true } });
  if (!doc) return jsonError(`文档不存在：${id}`, 404);

  const rows = await prisma.documentRevision.findMany({
    where: { documentId: id },
    orderBy: { createdAt: "desc" },
    select: { id: true, note: true, createdAt: true, content: true },
  });

  return Response.json({
    revisions: rows.map((row) => ({
      id: row.id,
      note: row.note,
      createdAt: row.createdAt.getTime(),
      chars: row.content.length,
    })),
  });
});

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const { id } = await ctx.params;
  const body = (await readJson(req)) as Partial<{ note: string }> | null;

  const note = (body?.note ?? "").trim().slice(0, 60) || MANUAL_NOTE;
  const row = await snapshotDocument(id, note);
  if (!row) return jsonError(`文档不存在：${id}`, 404);

  return Response.json(
    { revision: { id: row.id, note, createdAt: row.createdAt.getTime() } },
    { status: 201 },
  );
});
