"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, EyeOff, RotateCcw } from "lucide-react";
import { toast } from "sonner";

import { cn } from "@/lib/utils";
import type { WikiIssueStatus } from "@/lib/wiki/issues-pure";

/**
 * 体检问题的三个显式动作（批 3 A4）：
 *   - 忽略：必须写一句原因（`ignored` 状态机要求），下次体检不再提示；
 *   - 已处理：人自己修完了，问题结案；
 *   - 重新打开：把忽略 / 已处理 / 已失效的问题放回待处理。
 *
 * 只调用 `/api/wiki/issues`（状态迁移唯一入口）；不改文档、不派任务。
 */
export function WikiIssueActions({ id, status }: { id: string; status: WikiIssueStatus }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [ignoring, setIgnoring] = useState(false);
  const [reason, setReason] = useState("");

  async function change(next: WikiIssueStatus, note?: string): Promise<void> {
    setBusy(true);
    try {
      const res = await fetch("/api/wiki/issues", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, status: next, reason: note }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "更新失败");
      toast.success(
        next === "ignored" ? "已忽略这条问题" : next === "resolved" ? "已标记处理" : "已重新打开",
      );
      setIgnoring(false);
      setReason("");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "更新失败");
    } finally {
      setBusy(false);
    }
  }

  if (ignoring) {
    return (
      <div className="mt-1 space-y-1.5">
        <textarea
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={2}
          maxLength={200}
          placeholder="为什么先不修（必填，最多 200 字）"
          className="w-full resize-none rounded-lg border border-foreground/12 bg-background/60 px-2 py-1.5 text-2xs text-foreground outline-none focus:border-brand/40"
        />
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={busy || reason.trim().length === 0}
            onClick={() => void change("ignored", reason.trim())}
            className={ACTION_CLASS}
          >
            确认忽略
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setIgnoring(false);
              setReason("");
            }}
            className={cn(ACTION_CLASS, "text-muted-foreground")}
          >
            取消
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5">
      {status === "open" ? (
        <>
          <button type="button" disabled={busy} onClick={() => setIgnoring(true)} className={ACTION_CLASS}>
            <EyeOff className="size-3" aria-hidden />
            忽略
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void change("resolved")}
            className={ACTION_CLASS}
          >
            <Check className="size-3" aria-hidden />
            已处理
          </button>
        </>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() => void change("open")}
          className={ACTION_CLASS}
        >
          <RotateCcw className="size-3" aria-hidden />
          重新打开
        </button>
      )}
    </div>
  );
}

const ACTION_CLASS =
  "inline-flex items-center gap-1 rounded-lg border border-foreground/12 bg-background/60 px-2 py-1 text-3xs text-foreground transition hover:border-foreground/25 disabled:opacity-50";
