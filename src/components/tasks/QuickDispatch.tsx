"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

import type { TaskKind, TaskSource } from "@/lib/agent/types";

/**
 * 一键派发按钮（工作台「今天」第一屏用）。
 *
 * 与 TaskComposer / SuggestionBar 同一套下发口径（POST /api/agent/tasks），
 * 只是形态更轻：首页不需要一整块面板，一个可点的建议动作就够。
 *
 * B5 反馈修正：成功后**保持 busy**，并延迟一次 refresh 让服务端渲染出
 * 「正在生成」卡片——之前 finally 立刻复位、又马上 refresh，用户看不到反馈，
 * 会以为没点到而重复点击（于是产生重复的今日上下文）。失败才复位允许重试。
 */
export function QuickDispatch({
  kind,
  children,
  busyLabel = "正在派发…",
  source = "today",
  className,
}: {
  kind: TaskKind;
  children: ReactNode;
  /** 进行中的文案（默认通用；今日上下文传「正在生成今日上下文…」）。 */
  busyLabel?: string;
  /** 下发来源（度量用；Wiki 首页传 "wiki"）。 */
  source?: TaskSource;
  className?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/agent/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, source }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      // 不立即 refresh：先让按钮进入持久的「生成中」态，随后再换成服务端卡片。
      // 800ms 足够 createAgentTask 落库，也避免 refresh 把刚给出的反馈冲掉。
      setTimeout(() => router.refresh(), 800);
    } catch (e) {
      setError(e instanceof Error ? e.message : "下发失败，请稍后重试");
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => void run()}
        className={className}
        aria-busy={busy}
      >
        {busy ? <Loader2 className="size-3 animate-spin" /> : null}
        {busy ? busyLabel : children}
      </button>
      {error ? <span className="text-2xs text-destructive">{error}</span> : null}
    </>
  );
}
