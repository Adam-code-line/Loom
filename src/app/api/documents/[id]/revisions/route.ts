import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { requireUser } from "@/lib/session";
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

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;

  // 看版本 = 读内容：view 及以上（团队协作 §4.3）。
  const vis = await loadVisibility(user.id);
  const doc = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis) },
    select: { id: true },
  });
  if (!doc) return jsonError(`文档不存在：${id}`, 404);

  // 列表只读元数据：chars 在快照时写入，不再为了算字数把每条正文拉出来
  // （版本多 / 文档大时这是线性的内存与 DB 读放大，§6.4）。
  const rows = await prisma.documentRevision.findMany({
    where: { documentId: id },
    orderBy: { createdAt: "desc" },
    select: { id: true, note: true, createdAt: true, chars: true, authorId: true },
  });

  // 署名批量解析（revision 与 user 不建外键关系，与评论/活动同一待遇）。
  const authorIds = [...new Set(rows.map((r) => r.authorId).filter((v): v is string => Boolean(v)))];
  const authors = authorIds.length
    ? await prisma.user.findMany({
        where: { id: { in: authorIds } },
        select: { id: true, name: true, email: true },
      })
    : [];
  const nameById = new Map(authors.map((u) => [u.id, u.name || u.email || "（用户已注销）"]));

  return Response.json({
    revisions: rows.map((row) => ({
      id: row.id,
      note: row.note,
      createdAt: row.createdAt.getTime(),
      chars: row.chars,
      author: row.authorId ? (nameById.get(row.authorId) ?? "（用户已注销）") : null,
    })),
  });
});

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const body = (await readJson(req)) as Partial<{ note: string }> | null;

  // 先验 edit 权限再快照（snapshotDocument 按 id 写，得保证有权写这份文档）。
  const vis = await loadVisibility(user.id);
  const owned = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis, "edit") },
    select: { id: true },
  });
  if (!owned) return jsonError(`文档不存在：${id}`, 404);

  const note = (body?.note ?? "").trim().slice(0, 60) || MANUAL_NOTE;
  // 署名（P1 批次④）：手动存版本的人可能是 edit 档接收者，不止 owner。
  const row = await snapshotDocument(id, note, user.id);
  if (!row) return jsonError(`文档不存在：${id}`, 404);

  return Response.json(
    { revision: { id: row.id, note, createdAt: row.createdAt.getTime() } },
    { status: 201 },
  );
});
