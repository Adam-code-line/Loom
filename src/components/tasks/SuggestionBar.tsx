"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Lightbulb, Loader2 } from "lucide-react";

/**
 * 建议条（任务台顶部，docs/05-对话与Agent/Agent编排方案.md §11，A3）。
 *
 * 信号在**页面打开时现算**（RSC 侧，见 /tasks 页），这里只负责展示与
 * 一键触发——不做后台扫描器："到点了该做点什么"是打开任务台那一刻的
 * 判断，不是一张要维护的待办表。
 *
 * B4：信号层扩到"提案积压 / 未读评论"这类**不下发任务**的建议，
 * 所以 kind 可空，改用 href 导航。
 */

export interface TaskSuggestion {
  kind?: "inbox_triage" | "lint_audit" | "daily_brief" | "wiki_compile";
  /** 不可下发任务时的跳转目标（任务台待签收 / 文档列表）。 */
  href?: string;
  label: string;
  hint: string;
}

const CHIP_CLASS =
  "group inline-flex items-center gap-1.5 rounded-full border border-foreground/12 bg-card px-3 py-1.5 text-2xs text-foreground transition hover:border-brand/40 disabled:cursor-not-allowed disabled:opacity-60";

import type { TaskSource } from "@/lib/agent/types";

export function SuggestionBar({
  suggestions,
  source,
}: {
  suggestions: TaskSuggestion[];
  /** 来源入口（B4）：今天页 / 任务台各自上报，质量区按来源看转化。 */
  source: TaskSource;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (suggestions.length === 0) return null;

  async function run(suggestion: TaskSuggestion) {
    if (!suggestion.kind) return;
    setBusy(suggestion.label);
    setError(null);
    try {
      const res = await fetch("/api/agent/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: suggestion.kind, source }),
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
        {suggestions.map((suggestion) => {
          if (suggestion.kind) {
            return (
              <button
                key={suggestion.label}
                type="button"
                disabled={busy !== null}
                onClick={() => void run(suggestion)}
                title={suggestion.hint}
                className={CHIP_CLASS}
              >
                {busy === suggestion.label ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <ArrowRight className="size-3 text-brand" />
                )}
                {suggestion.label}
              </button>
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
      {error ? <p className="mt-2 text-2xs text-destructive">{error}</p> : null}
    </div>
  );
}
