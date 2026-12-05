"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Lightbulb, Loader2 } from "lucide-react";

/**
 * 建议条（任务台顶部，docs/Agent编排方案.md §11，A3）。
 *
 * 信号在**页面打开时现算**（RSC 侧，见 /tasks 页），这里只负责展示与
 * 一键触发——不做后台扫描器："到点了该做点什么"是打开任务台那一刻的
 * 判断，不是一张要维护的待办表。
 */

export interface TaskSuggestion {
  kind: "inbox_triage" | "lint_audit" | "daily_brief" | "wiki_compile";
  label: string;
  hint: string;
}

export function SuggestionBar({ suggestions }: { suggestions: TaskSuggestion[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (suggestions.length === 0) return null;

  async function run(suggestion: TaskSuggestion) {
    setBusy(suggestion.label);
    setError(null);
    try {
      const res = await fetch("/api/agent/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: suggestion.kind }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "下发失败，请稍后重试");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="rounded-2xl border border-brand/25 bg-brand/[0.04] px-4 py-3">
      <p className="flex items-center gap-1.5 text-xs font-medium text-brand">
        <Lightbulb className="size-3.5" />
        现在值得做
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {suggestions.map((suggestion) => (
          <button
            key={suggestion.label}
            type="button"
            disabled={busy !== null}
            onClick={() => void run(suggestion)}
            title={suggestion.hint}
            className="group inline-flex items-center gap-1.5 rounded-full border border-foreground/12 bg-card px-3 py-1.5 text-2xs text-foreground transition hover:border-brand/40 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy === suggestion.label ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <ArrowRight className="size-3 text-brand" />
            )}
            {suggestion.label}
          </button>
        ))}
      </div>
      {error ? <p className="mt-2 text-2xs text-destructive">{error}</p> : null}
    </div>
  );
}
