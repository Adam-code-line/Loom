"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Trash2 } from "lucide-react";

/**
 * 清理历史重复的今日上下文（B5）。
 *
 * 只在服务端检测到重复时渲染（在飞任务 >1 或同一天有多份待签收简报）。
 * 点击后把多余的任务置为已取消、旧提案置为已取代——不删除，保留审计痕迹。
 */
export function DedupBriefButton({ count }: { count: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/agent/tasks/dedup", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        canceledTasks?: number;
        supersededProposals?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setDone(
        `已取消 ${data.canceledTasks ?? 0} 个重复任务，取代 ${data.supersededProposals ?? 0} 份旧简报`,
      );
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "清理失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2 text-2xs text-amber-700 dark:text-amber-400">
      <span>
        检测到 {count} 条重复的今日上下文（重复点击会各跑一次）。
      </span>
      <button
        type="button"
        disabled={busy || Boolean(done)}
        onClick={() => void run()}
        className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-card px-2 py-1 font-medium text-amber-700 transition hover:bg-amber-500/10 disabled:opacity-60 dark:text-amber-400"
      >
        {busy ? <Loader2 className="size-3 animate-spin" /> : <Trash2 className="size-3" />}
        {done ? "已清理" : "立即清理"}
      </button>
      {done ? <span className="text-muted-foreground">{done}</span> : null}
      {error ? <span className="text-destructive">{error}</span> : null}
    </div>
  );
}
