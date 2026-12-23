import Link from "next/link";
import { Loader2, Sparkles } from "lucide-react";

import { compileTopicPrompt, taskChatHref } from "@/lib/agent/chat-prompts";

/**
 * 「生成主题」入口（P1 派发入口收敛；原 wiki_compile 下发按钮）。
 *
 * 只表达**新建/编译**这一种用户意图：
 *   - 并入已有主题页是**自动**的——转正 / 导入 / 改标签时由 L0 判定并入队，
 *     用户界面因此没有「并入」按钮；
 *   - 新建会产出新内容、门槛只有 3 篇同标签，保留手动触发，让用户掌控
 *     「库里出现什么新页」。
 *
 * 现在改为带着指令去对话，由对话模型调用 dispatch_task（提案制，签收后才落库）。
 * `inFlight` 由服务端传入：同 tag 已有在途任务（含待签收）时显示「处理中…」，
 * 配合服务端 tag 级去重，避免重复下发。
 */
export function CompileTopicButton({
  tag,
  inFlight = false,
  size = "md",
}: {
  tag: string;
  inFlight?: boolean;
  size?: "sm" | "md";
}) {
  if (inFlight) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />
        处理中…
      </span>
    );
  }

  const pad = size === "sm" ? "px-2 py-0.5 text-3xs" : "px-2.5 py-1 text-2xs";

  return (
    <Link
      href={taskChatHref(compileTopicPrompt(tag))}
      title={`去对话里让 AI 把「${tag}」标签簇编译成主题页（产出待签收提案）`}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-brand/30 bg-brand/5 font-medium text-brand transition hover:bg-brand/10 ${pad}`}
    >
      <Sparkles className="size-3" />
      生成主题
    </Link>
  );
}
