import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

/**
 * 会话归类与任务绑定的**唯一写入口**（任务对话收敛方案 P1）。
 *
 * 会话分类（Conversation.kind）是派生标记：消息同步看到 task meta、或对话里
 * 成功派发任务时调用这里，把会话单向升级为 task（chat → task，不回退），
 * 并在任务的 conversationId 为空时补上发起会话。
 *
 * 两个调用点覆盖两类情况：
 *   1. 已有会话里派发：dispatch_task 拿到了 ctx.conversationId，直接调用；
 *   2. /c/new 首轮派发：工具执行时会话尚未落库，由消息同步按 Message.meta.task 回填。
 *
 * 去重命中已有任务时不覆盖它原来的 conversationId（一个任务只认一个发起会话），
 * 但当前会话仍会因消息带 task meta 被标成任务会话。
 */
export async function attachTaskToConversation(input: {
  ownerId: string;
  conversationId: string;
  taskId: string;
}): Promise<{ bound: boolean; promoted: boolean }> {
  // 归属都在 where 里校验：不是自己的任务 / 会话一律不写，也不暴露存在性。
  const bound = await prisma.agentTask.updateMany({
    where: { id: input.taskId, ownerId: input.ownerId, conversationId: null },
    data: { conversationId: input.conversationId },
  });
  const promoted = await prisma.conversation.updateMany({
    where: { id: input.conversationId, ownerId: input.ownerId, kind: { not: "task" } },
    data: { kind: "task" },
  });

  if (bound.count > 0 || promoted.count > 0) {
    logEvent("conversation.task_link", {
      conversationId: input.conversationId.slice(0, 8),
      taskId: input.taskId.slice(0, 8),
      bound: bound.count > 0,
      promoted: promoted.count > 0,
    });
  }
  return { bound: bound.count > 0, promoted: promoted.count > 0 };
}
