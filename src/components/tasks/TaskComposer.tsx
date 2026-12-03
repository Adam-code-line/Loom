"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, Inbox, Library, Loader2, Sparkles, Stethoscope } from "lucide-react";

/**
 * 任务下发面板（任务台顶部）。
 *
 * 四个入口：
 *   - **模板卡**（收件箱整理 / 文档体检 / 今日上下文 / 编译主题页）：一键建任务，不需要写目标——
 *     kind 自带默认目标（lib/agent/types 的 DEFAULT_GOALS，偏好不写进前端）；
 *   - **自定义目标**：custom 只带只读工具（查文档），面板上如实说明，
 *     不让人期待"它能替你改库"。
 *
 * 建完任务 router.refresh()：任务行会出现在"进行中"，worker（dev 内嵌）随后接活。
 */
export function TaskComposer({ inboxCount }: { inboxCount: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState<
    "inbox_triage" | "lint_audit" | "daily_brief" | "wiki_compile" | "custom" | null
  >(null);
  const [goal, setGoal] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(
    kind: "inbox_triage" | "lint_audit" | "daily_brief" | "wiki_compile" | "custom",
    text?: string,
  ) {
    setBusy(kind);
    setError(null);
    try {
      const res = await fetch("/api/agent/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, ...(text ? { goal: text } : {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (kind === "custom") setGoal("");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "下发失败，请稍后重试");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid gap-3 md:grid-cols-2">
      <button
        type="button"
        disabled={busy !== null || inboxCount === 0}
        onClick={() => void submit("inbox_triage")}
        className="group flex items-start gap-3 rounded-2xl border border-foreground/10 bg-card px-4 py-4 text-left shadow-panel transition hover:border-brand/40 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Inbox className="mt-0.5 size-4 shrink-0 text-brand" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-sm font-medium text-foreground">
            整理收件箱
            {busy === "inbox_triage" ? <Loader2 className="size-3.5 animate-spin" /> : null}
          </span>
          <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
            {inboxCount > 0
              ? `为 ${inboxCount} 份草稿建议标签与目录，必要时提出归并；全部以提案形式等你签收。`
              : "收件箱里还没有草稿——先去对话里把一条回答「存为文档」。"}
          </span>
        </span>
      </button>

      <button
        type="button"
        disabled={busy !== null}
        onClick={() => void submit("lint_audit")}
        className="group flex items-start gap-3 rounded-2xl border border-foreground/10 bg-card px-4 py-4 text-left shadow-panel transition hover:border-brand/40 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Stethoscope className="mt-0.5 size-4 shrink-0 text-brand" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-sm font-medium text-foreground">
            跑一次文档体检
            {busy === "lint_audit" ? <Loader2 className="size-3.5 animate-spin" /> : null}
          </span>
          <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
            六类规则全库扫描（孤儿 / 语义 / 引用 / 幽灵双链 / 空壳与重复主题），产出体检报告与修复提案。
          </span>
        </span>
      </button>

      <button
        type="button"
        disabled={busy !== null}
        onClick={() => void submit("daily_brief")}
        className="group flex items-start gap-3 rounded-2xl border border-foreground/10 bg-card px-4 py-4 text-left shadow-panel transition hover:border-brand/40 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <CalendarClock className="mt-0.5 size-4 shrink-0 text-brand" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-sm font-medium text-foreground">
            生成今日上下文
            {busy === "daily_brief" ? <Loader2 className="size-3.5 animate-spin" /> : null}
          </span>
          <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
            汇总近两天的文档变更、待签收提案与草稿，产出一篇《今日上下文》；没有新内容就如实说没有。
          </span>
        </span>
      </button>

      <button
        type="button"
        disabled={busy !== null}
        onClick={() => void submit("wiki_compile")}
        className="group flex items-start gap-3 rounded-2xl border border-foreground/10 bg-card px-4 py-4 text-left shadow-panel transition hover:border-brand/40 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Library className="mt-0.5 size-4 shrink-0 text-brand" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-sm font-medium text-foreground">
            编译主题页
            {busy === "wiki_compile" ? <Loader2 className="size-3.5 animate-spin" /> : null}
          </span>
          <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
            把同标签的文档聚成主题簇编译成主题页：已有主题页的并入、没有的新建；每条结论带来源，
            预算不够就标「部分完成」。
          </span>
        </span>
      </button>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          const text = goal.trim();
          if (text) void submit("custom", text);
        }}
        className="flex flex-col rounded-2xl border border-foreground/10 bg-card px-4 py-4 shadow-panel md:col-span-2"
      >
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Sparkles className="size-4 text-muted-foreground" />
          自定义任务
        </span>
        <textarea
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          rows={2}
          maxLength={2000}
          placeholder="描述你想让 Agent 做什么（当前版本只有只读工具：查文档、读文档）"
          className="mt-2 w-full resize-none rounded-lg border border-foreground/12 bg-background/60 px-2.5 py-2 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-[10px] text-muted-foreground/70">
            写操作（整理 / 体检修复）走上面的模板任务，产出提案待签收
          </span>
          <button
            type="submit"
            disabled={busy !== null || !goal.trim()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-[11px] font-medium text-background transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy === "custom" ? <Loader2 className="size-3 animate-spin" /> : null}
            下发任务
          </button>
        </div>
      </form>

      {error ? (
        <p className="rounded-lg border border-destructive/30 bg-destructive/[0.04] px-3 py-2 text-xs text-destructive md:col-span-2">
          {error}
        </p>
      ) : null}
    </div>
  );
}
