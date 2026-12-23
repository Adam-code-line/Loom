import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { toChatMessage } from "@/lib/db-mappers";
import { requireUser } from "@/lib/session";

/**
 * /api/conversations/[id]
 *
 *   GET    读取会话 + 全部消息（按时间正序），用于 /c/[id] 首屏水合。
 *   PATCH  改标题与模型（模型是"该会话默认用什么模型"，切换后只影响后续消息）。
 *   DELETE 删除会话（消息与块行由 onDelete: Cascade 一并清掉）。
 *
 * 归属校验（上线前准备方案 §1.3）：所有查询/写入都带 ownerId——
 * 不是你的会话和"不存在的会话"一样回 404（不暴露存在性）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;

  const row = await prisma.conversation.findFirst({
    where: { id, ownerId: user.id },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });

  if (!row) return jsonError(`会话不存在：${id}`, 404);

  return Response.json({
    conversation: {
      id: row.id,
      title: row.title,
      providerId: row.providerId,
      modelId: row.modelId,
      kind: row.kind === "task" ? "task" : "chat",
      createdAt: row.createdAt.getTime(),
      updatedAt: row.updatedAt.getTime(),
    },
    messages: row.messages.map(toChatMessage),
  });
});

export const PATCH = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const body = await readJson(req);
  const params = (body ?? {}) as Partial<{
    title: string;
    providerId: string;
    modelId: string;
  }>;

  const data: Record<string, string> = {};
  if (typeof params.title === "string" && params.title.trim()) {
    data.title = params.title.trim().slice(0, 80);
  }
  if (typeof params.providerId === "string" && params.providerId) {
    data.providerId = params.providerId;
  }
  if (typeof params.modelId === "string" && params.modelId) {
    data.modelId = params.modelId;
  }
  if (Object.keys(data).length === 0) {
    return jsonError("没有可更新的字段（title / providerId / modelId）");
  }

  // 先验归属再改（findFirst 带 ownerId，不是你的 id 同样 404）。
  const owned = await prisma.conversation.findFirst({
    where: { id, ownerId: user.id },
    select: { id: true },
  });
  if (!owned) return jsonError(`会话不存在：${id}`, 404);

  const row = await prisma.conversation.update({ where: { id }, data });
  return Response.json({
    conversation: {
      id: row.id,
      title: row.title,
      providerId: row.providerId,
      modelId: row.modelId,
      updatedAt: row.updatedAt.getTime(),
    },
  });
});

export const DELETE = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  // deleteMany + count：归属校验与删除一次完成（原子，无 TOCTOU 窗口）。
  const result = await prisma.conversation.deleteMany({ where: { id, ownerId: user.id } });
  if (result.count === 0) return jsonError(`会话不存在：${id}`, 404);
  return Response.json({ ok: true });
});
