import type { ChatMessage, ChatStreamStatus, ChatTaskRef } from "./types";

/**
 * 对话 → 后台任务的状态回流（docs/05-对话与Agent/对话与Agent边界收敛方案.md D1）。
 *
 * 两个纯函数把"工具结果 / 状态帧"翻译成消息上的任务引用：
 *   - 服务端：从 dispatch_task 的 meta 生成状态帧；
 *   - 客户端：从状态帧取出任务，挂到正在生成的消息上。
 *
 * 放在 chat 层而不是 agent 层：它只依赖 ChatStreamStatus，不碰 prisma，
 * 因此客户端与服务端都能 import，也方便 verify 直测。
 */

/** dispatch_task 的 meta → 状态帧；形状不对返回 null（不发坏帧）。 */
export function taskFrameFromToolMeta(
  meta: unknown,
): Extract<ChatStreamStatus, { stage: "task_dispatched" }> | null {
  if (!meta || typeof meta !== "object") return null;
  const row = meta as Record<string, unknown>;
  if (typeof row.taskId !== "string" || row.taskId.length === 0) return null;
  return {
    stage: "task_dispatched",
    taskId: row.taskId,
    kind: typeof row.kind === "string" ? row.kind : "",
    label: typeof row.label === "string" ? row.label : undefined,
    goal: typeof row.goal === "string" ? row.goal : "",
  };
}

/** 状态帧 → 消息上的任务引用；不是任务帧返回 null。 */
export function taskRefFromStatus(
  status: ChatStreamStatus | null | undefined,
): ChatTaskRef | null {
  if (!status || status.stage !== "task_dispatched") return null;
  return {
    id: status.taskId,
    kind: status.kind,
    label: status.label,
    goal: status.goal,
  };
}

/**
 * 从消息列表里取出附带的任务 id（去重）。
 * 消息同步（P1）据它回绑 AgentTask.conversationId 并把会话标为任务会话。
 */
export function taskIdsFromMessages(messages: readonly ChatMessage[]): string[] {
  const ids = new Set<string>();
  for (const message of messages) {
    const id = message.task?.id;
    if (typeof id === "string" && id.length > 0) ids.add(id);
  }
  return [...ids];
}
