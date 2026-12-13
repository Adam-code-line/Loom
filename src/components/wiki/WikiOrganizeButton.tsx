"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2, Sparkles } from "lucide-react";

/**
 * 「让 AI 整理」：下发一次索引结构整理任务（wiki_organize）。
 *
 * 与手动拖拽互补：手动是精确调整，AI 负责把散落的未归入主题归入合适索引、
 * 必要时建议新建少量索引。产出始终是**一条待签收提案**，到任务台整批签收后
 * 才写导航——按钮本身不直接改任何结构（不做假入口）。
 */
export function WikiOrganizeButton() {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    if (busy || done) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/agent/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "wiki_organize", source: "wiki" }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "下发失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
        已下发 · 完成后在任务台签收 ·
        <Link href="/today?view=all" className="text-brand hover:underline">
          查看进度
        </Link>
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void run()}
        disabled={busy}
        title="让 Agent 根据索引清单与未归入主题，产出一条待签收的结构调整提案"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-brand/30 bg-brand/5 px-2.5 py-1 text-2xs font-medium text-brand transition hover:bg-brand/10 disabled:opacity-60"
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Sparkles className="size-3.5" aria-hidden />}
        {busy ? "下发中…" : "让 AI 整理"}
      </button>
      {error ? <span className="text-2xs text-destructive">{error}</span> : null}
    </>
  );
}
