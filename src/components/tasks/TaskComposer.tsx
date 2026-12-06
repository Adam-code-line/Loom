"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  CalendarClock,
  Inbox,
  Library,
  Loader2,
  Sparkles,
  Stethoscope,
  type LucideIcon,
} from "lucide-react";

import { TASK_DEFINITIONS, type TaskDefinition } from "@/lib/agent/definitions";
import type { TaskKind } from "@/lib/agent/types";

/**
 * 任务下发面板（任务台顶部）。
 *
 * 模板卡由**任务定义注册表**驱动（B0）：新增一个 kind 只要在 definitions.ts
 * 注册，卡片就自动出现——不再需要在这里手写一遍标题与说明。
 * custom 仍走自由输入（它没有默认目标、只带只读工具）。
 *
 * 建完任务 router.refresh()：任务行会出现在"进行中"，worker（dev 内嵌）随后接活。
 */

const ICONS: Record<TaskKind, LucideIcon> = {
  inbox_triage: Inbox,
  lint_audit: Stethoscope,
  daily_brief: CalendarClock,
  wiki_compile: Library,
  custom: Sparkles,
};

// 今日上下文只属于「今天」第一屏（B5）：批量模板里不再重复给入口。
const TEMPLATES: TaskDefinition[] = (Object.keys(TASK_DEFINITIONS) as TaskKind[])
  .map((kind) => TASK_DEFINITIONS[kind])
  .filter((definition) => definition.card !== null && definition.kind !== "daily_brief");

export function TaskComposer({ inboxCount }: { inboxCount: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState<TaskKind | null>(null);
  const [goal, setGoal] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(kind: TaskKind, text?: string) {
    setBusy(kind);
    setError(null);
    try {
      const res = await fetch("/api/agent/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, source: "tasks", ...(text ? { goal: text } : {}) }),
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
      {TEMPLATES.map((definition) => {
        const Icon = ICONS[definition.kind];
        const disabled =
          busy !== null || (definition.kind === "inbox_triage" && inboxCount === 0);
        const description =
          definition.kind === "inbox_triage"
            ? inboxCount > 0
              ? `为 ${inboxCount} 份草稿建议标签与目录，必要时提出归并；全部以提案形式等你签收。`
              : "收件箱里还没有草稿——先去对话里把一条回答「存为文档」。"
            : definition.card!.description;
        return (
          <button
            key={definition.kind}
            type="button"
            disabled={disabled}
            onClick={() => void submit(definition.kind)}
            className="group flex items-start gap-3 rounded-2xl border border-foreground/10 bg-card px-4 py-4 text-left shadow-panel transition hover:border-brand/40 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Icon className="mt-0.5 size-4 shrink-0 text-brand" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                {definition.card!.title}
                {busy === definition.kind ? <Loader2 className="size-3.5 animate-spin" /> : null}
              </span>
              <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                {description}
              </span>
            </span>
          </button>
        );
      })}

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
          placeholder="描述你想让 Agent 做什么（可读文档、检索，也能产出待签收提案：新建 / 编辑 / 标签 / 移动 / 补链）"
          className="mt-2 w-full resize-none rounded-lg border border-foreground/12 bg-background/60 px-2.5 py-2 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-3xs text-muted-foreground/70">
            写操作（整理 / 体检修复）走上面的模板任务，产出提案待签收
          </span>
          <button
            type="submit"
            disabled={busy !== null || !goal.trim()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-2xs font-medium text-background transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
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
