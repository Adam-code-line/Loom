"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowDownToLine, Loader2, Sparkles } from "lucide-react";

type CompileIntent = "merge" | "new";

const COPY: Record<CompileIntent, { idle: string; busy: string; goal: (tag: string) => string }> = {
  merge: {
    idle: "并入",
    busy: "并入中…",
    goal: (tag) =>
      `并入「${tag}」主题：把标签相关但尚未声明来源的文档并进现有主题页，产出待签收提案。`,
  },
  new: {
    idle: "生成主题",
    busy: "生成中…",
    goal: (tag) => `生成「${tag}」主题页：簇内文档已给出，按主题页规范产出待签收提案。`,
  },
};

/**
 * Wiki 主题编译下发按钮（待并入用「并入」，待编译用「生成主题」）。
 *
 * 底层都走 wiki_compile + 提案制：任务只产出待签收提案，签收后才落库。
 * 用户界面不出现「编译」一词——那是后台机制；用户看到的是「并入 / 生成主题」。
 *
 * - `intent` 决定文案与目标描述；precompute 会根据簇覆盖关系自动让模型走
 *   propose_edit（并入）或 propose_new_doc（新建），这里只表达用户意图。
 * - `inFlight` 由服务端传入：同一 tag 已有在途任务（含待签收）时显示「处理中…」
 *   并禁用，配合服务端 tag 级去重，避免重复下发。
 */
export function CompileTopicButton({
  tag,
  intent = "new",
  inFlight = false,
  size = "md",
}: {
  tag: string;
  intent?: CompileIntent;
  inFlight?: boolean;
  size?: "sm" | "md";
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = COPY[intent];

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
          goal: copy.goal(tag),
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
        已下发 ·
        <Link href="/today?view=all" className="text-brand hover:underline">
          去任务台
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
        {busy ? (
          <Loader2 className="size-3 animate-spin" />
        ) : intent === "merge" ? (
          <ArrowDownToLine className="size-3" />
        ) : (
          <Sparkles className="size-3" />
        )}
        {busy ? copy.busy : copy.idle}
      </button>
      {error ? <span className="text-2xs text-destructive">{error}</span> : null}
    </>
  );
}
