"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

import type { TaskKind } from "@/lib/agent/types";

/**
 * 一键派发按钮（/today 第一屏用）。
 *
 * 与 TaskComposer / SuggestionBar 同一套下发口径（POST /api/agent/tasks），
 * 只是形态更轻：首页不需要一整块面板，一个可点的建议动作就够。
 */
export function QuickDispatch({
  kind,
  children,
  className,
}: {
  kind: TaskKind;
  children: ReactNode;
  className?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/agent/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, source: "today" }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "下发失败，请稍后重试");
    } finally {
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
      >
        {busy ? <Loader2 className="size-3 animate-spin" /> : null}
        {children}
      </button>
      {error ? <span className="text-2xs text-destructive">{error}</span> : null}
    </>
  );
}
