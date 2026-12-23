import Link from "next/link";
import { ArrowRight, Lightbulb } from "lucide-react";

/**
 * 建议条（今天页顶部，docs/05-对话与Agent/Agent编排方案.md §11，A3）。
 *
 * 信号在**页面打开时现算**（RSC 侧，见 today 页），这里只负责展示与跳转。
 *
 * P1 派发入口收敛：有 `kind` 的建议不再直接 POST /api/agent/tasks，而是
 * 带着对应的自然语言指令去对话（`/c/new?q=...`），由对话模型调用 dispatch_task；
 * 不需要派发的建议仍按 `href` 跳转。
 */

const CHIP_CLASS =
  "group inline-flex items-center gap-1.5 rounded-full border border-foreground/12 bg-card px-3 py-1.5 text-2xs text-foreground transition hover:border-brand/40 disabled:cursor-not-allowed disabled:opacity-60";

import { TASK_CHAT_PROMPTS, taskChatHref } from "@/lib/agent/chat-prompts";
import type { TaskKind } from "@/lib/agent/types";

export interface TaskSuggestion {
  kind?: TaskKind;
  /** 不需要派发任务时的跳转目标（待签收 / 文档列表）。 */
  href?: string;
  label: string;
  hint: string;
}

export function SuggestionBar({ suggestions }: { suggestions: TaskSuggestion[] }) {
  if (suggestions.length === 0) return null;

  return (
    <div className="rounded-2xl border border-brand/25 bg-brand/[0.04] px-4 py-3">
      <p className="flex items-center gap-1.5 text-xs font-medium text-brand">
        <Lightbulb className="size-3.5" />
        现在值得做
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {suggestions.map((suggestion) => {
          const prompt = suggestion.kind ? TASK_CHAT_PROMPTS[suggestion.kind] : null;
          if (prompt) {
            return (
              <Link
                key={suggestion.label}
                href={taskChatHref(prompt)}
                title={suggestion.hint}
                className={CHIP_CLASS}
              >
                <ArrowRight className="size-3 text-brand" />
                {suggestion.label}
              </Link>
            );
          }
          if (suggestion.href) {
            return (
              <Link
                key={suggestion.label}
                href={suggestion.href}
                title={suggestion.hint}
                className={CHIP_CLASS}
              >
                <ArrowRight className="size-3 text-brand" />
                {suggestion.label}
              </Link>
            );
          }
          return (
            <span key={suggestion.label} title={suggestion.hint} className={CHIP_CLASS}>
              {suggestion.label}
            </span>
          );
        })}
      </div>
    </div>
  );
}
