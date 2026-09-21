import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { toChatMessage } from "@/lib/db-mappers";

/**
 * /api/conversations/[id]
 *
 *   GET    读取会话 + 全部消息（按时间正序），用于 /c/[id] 首屏水合。
 *   PATCH  改标题与模型（模型是"该会话默认用什么模型"，切换后只影响后续消息）。
 *   DELETE 删除会话（消息与块行由 onDelete: Cascade 一并清掉）。
 *
 * 注意 id 用的是客户端传入的字符串，没有做"属于当前用户"的校验——
 * 本项目当前是单用户本地应用，没有账号体系。将来接入鉴权时，
 * 校验要加在这里（以及所有兄弟路由），而不是在客户端藏 id。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (_req: Request, ctx: Ctx): Promise<Response> => {
  const { id } = await ctx.params;

  const row = await prisma.conversation.findUnique({
    where: { id },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });

  if (!row) return jsonError(`会话不存在：${id}`, 404);

  return Response.json({
    conversation: {
      id: row.id,
      title: row.title,
      providerId: row.providerId,
      modelId: row.modelId,
      createdAt: row.createdAt.getTime(),
      updatedAt: row.updatedAt.getTime(),
    },
    messages: row.messages.map(toChatMessage),
  });
});

export const PATCH = route(async (req: Request, ctx: Ctx): Promise<Response> => {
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

export const DELETE = route(async (_req: Request, ctx: Ctx): Promise<Response> => {
  const { id } = await ctx.params;
  await prisma.conversation.delete({ where: { id } });
  return Response.json({ ok: true });
});
