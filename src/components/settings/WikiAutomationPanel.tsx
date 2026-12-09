"use client";

import { useState } from "react";
import { toast } from "sonner";

import { cn } from "@/lib/utils";

/**
 * Agent 自动化设置（Wiki 能力补强 P3-1）。
 *
 * 「每周自动体检」默认关：开启后调度器每周一跑一次 lint_audit，
 * 只产报告与修复提案，不自动改文档。环境变量 LOOM_AGENT_AUTO=1 是总闸，
 * 没开时这里的开关不会生效——面板会如实说明。
 */
export function WikiAutomationPanel({
  initialAutoLint,
  deployEnabled,
}: {
  initialAutoLint: boolean;
  deployEnabled: boolean;
}) {
  const [enabled, setEnabled] = useState(initialAutoLint);
  const [busy, setBusy] = useState(false);

  async function toggle(next: boolean): Promise<void> {
    setBusy(true);
    const previous = enabled;
    setEnabled(next);
    try {
      const res = await fetch("/api/prefs/agent", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ json: { autoLintWeekly: next } }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error ?? "保存失败");
      }
      toast.success(next ? "已开启每周自动体检" : "已关闭每周自动体检");
    } catch (error) {
      setEnabled(previous);
      toast.error(error instanceof Error ? error.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">Agent 自动化</p>
          <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            每周一自动体检：检查孤立页面、疑似矛盾、缺失互链与结构缺失，
            只产出报告与修复提案，不会自动改文档。
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="每周自动体检"
          disabled={busy}
          onClick={() => void toggle(!enabled)}
          className={cn(
            "relative h-6 w-11 shrink-0 rounded-full border transition disabled:opacity-50",
            enabled
              ? "border-brand/50 bg-brand/80"
              : "border-foreground/15 bg-muted",
          )}
        >
          <span
            className={cn(
              "absolute top-0.5 size-5 rounded-full bg-background shadow-sm transition",
              enabled ? "left-[22px]" : "left-0.5",
            )}
          />
        </button>
      </div>
      {!deployEnabled ? (
        <p className="mt-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-2xs text-amber-700 dark:text-amber-300">
          部署环境未开启定时任务（LOOM_AGENT_AUTO=1），此开关暂不生效；仍可在任务台手动体检。
        </p>
      ) : null}
    </section>
  );
}
