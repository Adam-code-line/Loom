import { TASK_DEFINITIONS, TASK_KINDS, type TaskKind } from "./definitions";

/**
 * 派发入口收敛（任务对话收敛方案 P1）：原来直接 POST /api/agent/tasks 的按钮
 * 改为「带着这句指令去对话」——跳 `/c/new?q=...`，由对话模型调用 dispatch_task。
 *
 * 指令本体在 `TaskDefinition.chatPrompt`（定义注册表唯一来源），这里派生并保持
 * 既有的 `TASK_CHAT_PROMPTS` 导出形状。指令是自然语言请求（不是内部参数），
 * 用户可读、可改、可追问。
 */
export const TASK_CHAT_PROMPTS: Record<TaskKind, string> = Object.fromEntries(
  TASK_KINDS.map((kind) => [kind, TASK_DEFINITIONS[kind].chatPrompt]),
) as Record<TaskKind, string>;

/** 指定标签簇编译主题页的对话指令（带上标签，模型据此收窄 scope）。 */
export function compileTopicPrompt(tag: string): string {
  return `帮我编译「${tag}」这个主题，生成或更新主题页。`;
}

/** 带指令打开新对话（复用现有 ?q= 首条发送通路）。 */
export function taskChatHref(prompt: string): string {
  return `/c/new?q=${encodeURIComponent(prompt)}`;
}
