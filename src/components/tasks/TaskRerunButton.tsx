"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, RotateCcw } from "lucide-react";

import { taskBoardKey } from "@/lib/queries/tasks";

/** 重跑失败 / 已取消 / 已过期任务（按原 kind / 目标 / 预算再派一条）。 */
export function TaskRerunButton({
  taskId,
  label = "重试",
  onRerun,
}: {
  taskId: string;
  label?: string;
  /** 自定义重跑后的处理（对话任务卡用它展示新任务链接）；不传沿用 router.refresh()。 */
  onRerun?: (newTaskId: string) => void | Promise<void>;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function rerun() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/agent/tasks/${taskId}/rerun`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        taskId?: string;
      };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      void queryClient.invalidateQueries({ queryKey: taskBoardKey() });
      if (onRerun && data.taskId) {
        await onRerun(data.taskId);
      } else {
        router.refresh();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "重跑失败");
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
        onClick={() => void rerun()}
        className="inline-flex items-center gap-1 rounded-lg border border-foreground/12 px-2 py-0.5 text-3xs text-muted-foreground transition hover:border-brand/40 hover:text-brand disabled:cursor-wait disabled:opacity-60"
      >
        {busy ? (
          <Loader2 className="size-3 animate-spin" />
        ) : (
          <RotateCcw className="size-3" />
        )}
        {label}
      </button>
    </span>
  );
}
