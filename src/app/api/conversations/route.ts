import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";

/**
 * GET  /api/conversations  会话列表（项目页用），按最近活跃倒序。
 * POST /api/conversations  新建会话。
 *
 * 会话在这里"先建后用"：/c/new 会先 POST 拿到一个真实 id 再跳转到 /c/<id>，
 * 这样刷新、分享、后退都能还原到同一段对话，而不是每次进入都是一张白纸。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const rows = await prisma.conversation.findMany({
    // 归属过滤：只看自己的会话（上线前准备方案 §1.3）
    where: { ownerId: user.id },
    orderBy: { updatedAt: "desc" },
    take: 100,
    include: {
      _count: { select: { messages: true } },
      // 列表只需要"最后一条消息是什么"来做摘要，不必把整段对话捞出来。
      messages: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { content: true, role: true },
      },
    },
  });

  return Response.json({
    conversations: rows.map((row) => ({
      id: row.id,
      title: row.title,
      providerId: row.providerId,
      modelId: row.modelId,
      createdAt: row.createdAt.getTime(),
      updatedAt: row.updatedAt.getTime(),
      messageCount: row._count.messages,
      preview: row.messages[0]?.content.slice(0, 120) ?? "",
    })),
  });
});

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = await readJson(req);
  const params = (body ?? {}) as Partial<{
    providerId: string;
    modelId: string;
    title: string;
  }>;

  if (!params.providerId || !params.modelId) {
    return jsonError("缺少必要字段：providerId / modelId");
  }

  const row = await prisma.conversation.create({
    data: {
      providerId: params.providerId,
      modelId: params.modelId,
      title: params.title?.trim() || "新对话",
      ownerId: user.id,
    },
  });

  return Response.json(
    {
      conversation: {
        id: row.id,
        title: row.title,
        providerId: row.providerId,
        modelId: row.modelId,
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
      },
    },
    { status: 201 },
  );
});
