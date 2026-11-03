import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { deriveDocumentBlocks, toDoc } from "@/lib/db-mappers";

/**
 * /api/documents/[id]
 *
 *   GET    取单份（含正文；阅读页首屏由 RSC 直查，这里给客户端刷新/跳转用）
 *   PATCH  改标题 / 正文 / 置顶 / 标签 / 正式化（inbox → false）
 *   DELETE 删除
 *
 * PATCH 收的是**整份 content**（不是块级 diff）：content 是事实来源，
 * 块只是它的派生物；块级编辑最终也要序列化回 content 再提交（见方案 §5.3）。
 * 因此这里没有任何"合并块"的逻辑——收到什么就存什么，blocks 由它现算。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (_req: Request, ctx: Ctx): Promise<Response> => {
  const { id } = await ctx.params;
  const row = await prisma.document.findUnique({ where: { id } });
  if (!row) return jsonError(`文档不存在：${id}`, 404);
  return Response.json({ document: toDoc(row) });
});

export const PATCH = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const { id } = await ctx.params;
  const body = (await readJson(req)) as Partial<{
    title: string;
    content: string;
    pinned: boolean;
    inbox: boolean;
    tags: string[];
    folderId: string | null;
  }> | null;

  const data: Record<string, unknown> = {};

  if (typeof body?.title === "string") {
    const title = body.title.trim();
    // 空标题不给过：列表里会出现一条无法辨认的条目。
    if (!title) return jsonError("标题不能为空");
    data.title = title.slice(0, 120);
  }

  if (typeof body?.content === "string") {
    data.content = body.content;
    // 正文变了，派生索引必须跟着重算（否则块数 / 列表摘要会对不上）。
    data.blocks = deriveDocumentBlocks(body.content);
  }

  if (typeof body?.pinned === "boolean") data.pinned = body.pinned;
  if (typeof body?.inbox === "boolean") data.inbox = body.inbox;
  if (Array.isArray(body?.tags)) {
    data.tags = JSON.stringify(body.tags.filter((tag) => typeof tag === "string"));
  }
  if (body && "folderId" in body) data.folderId = body.folderId ?? null;

  if (Object.keys(data).length === 0) {
    return jsonError("没有可更新的字段（title / content / pinned / inbox / tags / folderId）");
  }

  const row = await prisma.document.update({ where: { id }, data });
  return Response.json({ document: toDoc(row) });
});

export const DELETE = route(async (_req: Request, ctx: Ctx): Promise<Response> => {
  const { id } = await ctx.params;
  await prisma.document.delete({ where: { id } });
  return Response.json({ ok: true });
});
