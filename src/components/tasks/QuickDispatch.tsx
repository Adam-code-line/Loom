import type { ReactNode } from "react";
import Link from "next/link";

import { TASK_CHAT_PROMPTS, taskChatHref } from "@/lib/agent/chat-prompts";
import type { TaskKind } from "@/lib/agent/types";

/**
 * 「带指令去对话」入口（P1 派发入口收敛；原一键派发按钮）。
 *
 * 不再直接 POST /api/agent/tasks：跳到新对话并预填自然语言指令，
 * 由对话模型调用 dispatch_task，派发只保留对话一条路径。
 */
export function QuickDispatch({
  kind,
  prompt,
  children,
  className,
}: {
  kind: TaskKind;
  /** 覆盖默认指令（如「刷新今日上下文」）；不传用 TASK_CHAT_PROMPTS[kind]。 */
  prompt?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Link href={taskChatHref(prompt ?? TASK_CHAT_PROMPTS[kind])} className={className}>
      {children}
    </Link>
  );
}
