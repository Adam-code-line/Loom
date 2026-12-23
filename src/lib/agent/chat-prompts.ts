import type { TaskKind } from "./types";

/**
 * 派发入口收敛（任务对话收敛方案 P1）：原来直接 POST /api/agent/tasks 的按钮
 * 改为「带着这句指令去对话」——跳 `/c/new?q=...`，由对话模型调用 dispatch_task。
 *
 * 指令是自然语言请求（不是内部参数），用户可读、可改、可追问。
 */
export const TASK_CHAT_PROMPTS: Record<TaskKind, string> = {
  inbox_triage: "帮我整理一下收件箱里的草稿，给它们建议标签与文件夹。",
  lint_audit: "帮我给知识库做一次文档体检，出一份体检报告。",
  daily_brief: "帮我生成今天的上下文简报。",
  wiki_compile: "帮我编译一下最近的同主题文档，生成或更新主题页。",
  wiki_organize: "帮我整理一下知识区的索引结构。",
  custom: "帮我做一件事：",
};

/** 指定标签簇编译主题页的对话指令（带上标签，模型据此收窄 scope）。 */
export function compileTopicPrompt(tag: string): string {
  return `帮我编译「${tag}」这个主题，生成或更新主题页。`;
}

/** 带指令打开新对话（复用现有 ?q= 首条发送通路）。 */
export function taskChatHref(prompt: string): string {
  return `/c/new?q=${encodeURIComponent(prompt)}`;
}
