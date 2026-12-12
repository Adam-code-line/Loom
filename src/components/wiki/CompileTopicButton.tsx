"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2, Sparkles } from "lucide-react";

/**
 * 「生成主题」下发按钮：把一个标签簇整理成新的主题页（提案制，签收后才落库）。
 *
 * 只表达**新建**这一种用户意图：
 *   - 并入已有主题页是**自动**的——转正 / 导入 / 改标签时由 L0 判定并入队，
 *     用户界面因此没有「并入」按钮；
 *   - 新建会产出新内容、门槛只有 3 篇同标签，保留手动触发，让用户掌控
 *     「库里出现什么新页」。
 *
 * `inFlight` 由服务端传入：同 tag 已有在途任务（含待签收）时显示「处理中…」
 * 并禁用，配合服务端 tag 级去重，避免重复下发。
 */
export function CompileTopicButton({
  tag,
  inFlight = false,
  size = "md",
}: {
  tag: string;
  inFlight?: boolean;
  size?: "sm" | "md";
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    if (busy || done || inFlight) return;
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
          goal: `生成「${tag}」主题页：簇内文档已给出，按主题页规范产出待签收提案。`,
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

  if (inFlight) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />
        处理中…
      </span>
    );
  }

  if (done) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
        已下发 · 完成后通知你 ·
        <Link href="/today?view=all" className="text-brand hover:underline">
          查看进度
        </Link>
      </span>
    );
  }

  const pad = size === "sm" ? "px-2 py-0.5 text-3xs" : "px-2.5 py-1 text-2xs";

  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => void run()}
        className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-brand/30 bg-brand/5 font-medium text-brand transition hover:bg-brand/10 disabled:opacity-60 ${pad}`}
      >
        {busy ? <Loader2 className="size-3 animate-spin" /> : <Sparkles className="size-3" />}
        {busy ? "生成中…" : "生成主题"}
      </button>
      {error ? <span className="text-2xs text-destructive">{error}</span> : null}
    </>
  );
}
