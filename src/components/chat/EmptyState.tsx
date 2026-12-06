"use client";

import { Sparkles } from "lucide-react";

import { LogoMark } from "@/components/brand/Logo";
import { WIKI_SEED_PROMPTS } from "@/lib/wiki/seed-prompts";

/**
 * 对话空状态：只回答"怎么开口"这一件事。
 *
 * 旧版把示例、能力清单（直接回答 / 整理成文档 / 派任务）、智库状态行与
 * 模板卡全部堆在首屏，第一眼没有焦点。现在做减法：
 *   - 一句标题 + 一句副标题，说明"能回答，也能整理成文档"；
 *   - 4 个示例 chip 直接用产品场景说话，不再另立能力清单；
 *   - 智库模板收成一行轻量链接，保留"一键建主题页"的发现入口。
 * 点击任一 chip 都只是把指令交给父组件的 onPick（发进对话），不替用户做主。
 */
const EXAMPLES = [
  "总结一下今天的讨论要点",
  "帮我把这段内容整理成一篇文档",
  "对比两个方案的优劣并给出建议",
  "起草一份本周工作周报",
];

export function EmptyState({
  onPick,
}: {
  onPick?: (prompt: string) => void;
}) {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col items-center py-20 text-center">
      <LogoMark size={32} />
      <h2 className="mt-5 text-xl font-semibold tracking-tight text-foreground">
        从一个问题开始
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">
        描述你的需求，Agent 会直接回答，或帮你整理成文档。
      </p>

      <div className="mt-7 flex w-full flex-wrap justify-center gap-2">
        {EXAMPLES.map((ex) => (
          <button
            key={ex}
            type="button"
            onClick={() => onPick?.(ex)}
            className="rounded-full border border-foreground/10 bg-card px-3.5 py-1.5 text-xs text-foreground shadow-panel transition hover:border-foreground/25"
          >
            {ex}
          </button>
        ))}
      </div>

      <div className="mt-10 w-full border-t border-foreground/[0.06] pt-5">
        <p className="text-2xs text-muted-foreground">
          或者，让 Agent 直接起草一篇主题页
        </p>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          {WIKI_SEED_PROMPTS.map((seed) => (
            <button
              key={seed.title}
              type="button"
              onClick={() => onPick?.(seed.prompt)}
              title={seed.description}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-muted-foreground transition hover:bg-card hover:text-foreground"
            >
              <Sparkles className="size-3.5 text-brand" aria-hidden />
              {seed.title}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
