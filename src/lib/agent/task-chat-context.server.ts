import { prisma } from "@/lib/db";

import {
  buildTaskConversationContext,
  type TaskChatProposalRow,
} from "./task-chat-context";
import { parseJsonObject } from "./types";

/**
 * 任务会话上下文的服务端取数（任务对话收敛方案 P3）。
 *
 * 只在会话 `kind = "task"` 时工作：知识对话直接返回 null（不额外查任务）。
 * 查询范围收窄到本会话最近 3 条任务与其提案，只取摘要级字段（不取 payload /
 * 提案正文），拼装交给纯函数 `buildTaskConversationContext`。
 */
export async function loadTaskConversationContext(input: {
  ownerId: string;
  conversationId: string;
}): Promise<string | null> {
  const conversation = await prisma.conversation.findFirst({
    where: { id: input.conversationId, ownerId: input.ownerId },
    select: { kind: true },
  });
  if (!conversation || conversation.kind !== "task") return null;

  const tasks = await prisma.agentTask.findMany({
    where: {
      ownerId: input.ownerId,
      conversationId: input.conversationId,
      supersededByTaskId: null,
    },
    orderBy: { createdAt: "desc" },
    take: 3,
    select: {
      id: true,
      kind: true,
      goal: true,
      status: true,
      output: true,
      createdAt: true,
    },
  });
  if (tasks.length === 0) return null;

  const proposals = await prisma.agentProposal.findMany({
    where: {
      ownerId: input.ownerId,
      taskId: { in: tasks.map((task) => task.id) },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      taskId: true,
      kind: true,
      status: true,
      rationale: true,
      createdAt: true,
    },
  });

  const byTask = new Map<string, TaskChatProposalRow[]>();
  for (const proposal of proposals) {
    const list = byTask.get(proposal.taskId) ?? [];
    list.push({
      id: proposal.id,
      kind: proposal.kind,
      status: proposal.status,
      rationale: proposal.rationale,
      createdAt: proposal.createdAt.getTime(),
    });
    byTask.set(proposal.taskId, list);
  }

  return buildTaskConversationContext(
    tasks.map((task) => {
      const output = parseJsonObject(task.output);
      return {
        id: task.id,
        kind: task.kind,
        goal: task.goal,
        status: task.status,
        summary: typeof output.summary === "string" ? output.summary : null,
        createdAt: task.createdAt.getTime(),
        proposals: byTask.get(task.id) ?? [],
      };
    }),
  );
}
