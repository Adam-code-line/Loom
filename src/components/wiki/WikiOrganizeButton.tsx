import Link from "next/link";
import { Sparkles } from "lucide-react";

import { TASK_CHAT_PROMPTS, taskChatHref } from "@/lib/agent/chat-prompts";

/**
 * 「让 AI 整理」入口（P1 派发入口收敛；原 wiki_organize 下发按钮）。
 *
 * 与手动拖拽互补：手动是精确调整，AI 负责把散落的未归入主题归入合适索引、
 * 必要时建议新建少量索引。现在改为带着指令去对话，由对话模型派发 wiki_organize；
 * 产出始终是**一条待签收提案**，整批签收后才写导航——按钮本身不直接改任何结构。
 */
export function WikiOrganizeButton() {
  return (
    <Link
      href={taskChatHref(TASK_CHAT_PROMPTS.wiki_organize)}
      title="去对话里让 AI 根据索引清单与未归入主题，产出一条待签收的结构调整提案"
      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-brand/30 bg-brand/5 px-2.5 py-1 text-2xs font-medium text-brand transition hover:bg-brand/10"
    >
      <Sparkles className="size-3.5" aria-hidden />
      让 AI 整理
    </Link>
  );
}
