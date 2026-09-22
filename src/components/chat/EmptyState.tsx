"use client";

import { Sparkles } from "lucide-react";

/**
 * 对话空状态：给用户 4 个示例 prompt，引导快速开始。
 *
 * 主题色仅用于左上小图标；示例 prompt 全部黑白灰。
 * 点击某个 prompt 不直接发起对话（那是父组件的事），仅展示 hover 反馈。
 */
const EXAMPLES = [
  "用一段话解释 Rust 的所有权机制",
  "给一个 SaaS 落地页的标题和文案建议",
  "对比一下 React 与 Vue 的虚拟 DOM 差异",
  "写一个 Python 函数：去除字符串里的所有空白字符",
];

export function EmptyState({
  onPick,
}: {
  onPick?: (prompt: string) => void;
}) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col items-center py-20 text-center">
      <span className="inline-flex size-10 items-center justify-center rounded-xl bg-brand text-brand-foreground">
        <Sparkles className="size-5" />
      </span>
      <h2 className="mt-5 text-2xl font-semibold tracking-tight text-foreground">
        从一个问题开始
      </h2>
      <p className="mt-2 max-w-md text-muted-foreground">
        选择一个示例，或在下方输入框中直接描述你的需求。对话支持 Markdown 排版。
      </p>
      <div className="mt-8 grid w-full grid-cols-1 gap-3 md:grid-cols-2">
        {EXAMPLES.map((ex) => (
          <button
            key={ex}
            type="button"
            onClick={() => onPick?.(ex)}
            className="rounded-xl border border-foreground/10 bg-card px-4 py-3 text-left text-sm text-foreground shadow-panel transition hover:border-foreground/25 hover:shadow-panel-lg"
          >
            {ex}
          </button>
        ))}
      </div>
    </div>
  );
}