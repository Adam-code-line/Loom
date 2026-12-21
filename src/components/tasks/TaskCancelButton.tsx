"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { taskBoardKey } from "@/lib/queries/tasks";

/** 取消排队中的任务（running 不提供硬杀，见 /api/agent/tasks/[id]/cancel 注释）。 */
export function TaskCancelButton({ taskId }: { taskId: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/agent/tasks/${taskId}/cancel`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      void queryClient.invalidateQueries({ queryKey: taskBoardKey() });
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "取消失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      {error ? <span className="text-3xs text-destructive">{error}</span> : null}
      <button
        type="button"
        disabled={busy}
        onClick={() => void cancel()}
        className="rounded-lg border border-foreground/12 px-2 py-0.5 text-3xs text-muted-foreground transition hover:border-destructive/40 hover:text-destructive disabled:cursor-wait disabled:opacity-60"
      >
        {busy ? <Loader2 className="size-3 animate-spin" /> : "取消"}
      </button>
    </span>
  );
}
