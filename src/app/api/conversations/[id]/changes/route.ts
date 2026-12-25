import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { prisma } from "@/lib/db";
import { loadConversationChangeViews } from "@/lib/agent/conversation-changes.server";

/**
 * GET /api/conversations/[id]/changes
 *
 * 对话右栏「产出 → 本次改动」的取数接口：本会话任务签收后**改动过**的文档
 * （整篇改写 / 相关主题 / 标签 / 移动），带签收时快照的行级 diff。
 *
 * 与 `/proposals`（待签收）同构：归属校验 + no-store，可见性在服务端读模型里收口。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;

  // 归属校验：不是你的会话与"不存在"同样处理（不暴露存在性）。
  const conversation = await prisma.conversation.findFirst({
    where: { id, ownerId: user.id },
    select: { id: true },
  });
  if (!conversation) return jsonError(`会话不存在：${id}`, 404);

  const changes = await loadConversationChangeViews({
    ownerId: user.id,
    conversationId: id,
  });

  return Response.json({ changes }, { headers: { "Cache-Control": "no-store" } });
});
