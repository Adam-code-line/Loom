import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { prisma } from "@/lib/db";
import { loadPendingProposalViewsForConversation } from "@/lib/agent/proposal-views.server";

/**
 * GET /api/conversations/[id]/proposals
 *
 * 对话右栏「产出 → 待签收」的取数接口：返回**发在这个会话里的任务**产出的
 * 全部待签收提案，形状与任务卡 / 工作台共用（`PendingProposalView`）。
 *
 * 为什么单独一个接口：右栏要一次拿全会话的待签收（可能来自多个任务），
 * 任务卡的 `/api/agent/tasks/[id]/proposals` 只覆盖单个任务；两条入口共用
 * 同一套视图装配与可见性闸，客户端不用自己拼。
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

  const proposals = await loadPendingProposalViewsForConversation({
    ownerId: user.id,
    conversationId: id,
  });

  return Response.json(
    { proposals },
    { headers: { "Cache-Control": "no-store" } },
  );
});
