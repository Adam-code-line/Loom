/**
 * 一轮流式回答的收尾（纯函数，便于单测）。
 *
 * 为什么必须有这一步：气泡的等待态判据是 `!message.done && !message.content`
 * （见 `MessageBubble.tsx`）。只要有一条助手消息停在这个状态，界面上的
 * "正在思考… 已等待 Ns" 就会一直转下去——上游断流、请求失败、错误帧之后
 * 没收到 done 帧，都会落到这里。
 *
 * 收尾规则：
 *   - 一个字都没产出（也没挂任务卡）→ **整条移除**：既不给用户留一个永远空白
 *     的助手气泡，也不让它被 `useConversationSync` 同步进库（错误原因由对话
 *     下方的错误横幅承担）；
 *   - 已有正文 → 标 `done: true`，保留已吐出的内容（已经是 done 的不重复改）。
 */
import type { ChatMessage } from "./types";

export function finalizeAssistantMessage(
  messages: ChatMessage[],
  assistantId: string,
): ChatMessage[] {
  const target = messages.find((m) => m.id === assistantId);
  if (!target) return messages;
  if (!target.content && !target.task) {
    return messages.filter((m) => m.id !== assistantId);
  }
  if (target.done) return messages;
  return messages.map((m) =>
    m.id === assistantId ? { ...m, done: true } : m,
  );
}
