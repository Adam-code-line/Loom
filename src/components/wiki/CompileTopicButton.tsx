"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2, Sparkles } from "lucide-react";

/**
 * 「开始编译」按钮（Wiki 首页待编译卡）：下发 wiki_compile，按标签收窄范围。
 *
 * 仍走提案制：任务只产出待签收提案，签收后才落库。成功后按钮停在「已下发」，
 * 并给一个任务台链接——避免用户以为没点到而重复下发。
 */
export function CompileTopicButton({ tag }: { tag: string }) {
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
        body: JSON.stringify({
          kind: "wiki_compile",
          source: "wiki",
          scope: { tag },
          goal: `编译主题「${tag}」：簇内文档已给出，按主题页规范产出待签收提案。`,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "下发失败，请稍后重试");
      setBusy(false);
    }
  }

  if (done) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
        已下发 ·
        <Link href="/today?view=all" className="text-brand hover:underline">
          去任务台
        </Link>
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => void run()}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-brand/30 bg-brand/5 px-2.5 py-1 text-2xs font-medium text-brand transition hover:bg-brand/10 disabled:opacity-60"
      >
        {busy ? <Loader2 className="size-3 animate-spin" /> : <Sparkles className="size-3" />}
        {busy ? "下发中…" : "开始编译"}
      </button>
      {error ? <span className="text-2xs text-destructive">{error}</span> : null}
    </>
  );
}
