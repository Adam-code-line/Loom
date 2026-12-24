"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Loader2, Play } from "lucide-react";

/**
 * 自定义任务模板的派发按钮（批 5 A8）。
 *
 * 模板已经把目标 / 作用域 / 预算定死，所以走确定性 POST（不经对话）——
 * 对话派发仍保留给自由目标；这条路径只为「我定义好的一件事」服务。
 * 派生任务永远是 kind=custom（只读 + 提案），签收后才落库。
 */
export function UserTaskTemplateButton({ templateId, label }: { templateId: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function dispatch(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/agent/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templateId, source: "tasks" }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(data?.error ?? "派发失败");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "派发失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        onClick={() => void dispatch()}
        disabled={busy}
        title={`按模板「${label}」派发任务（产出待签收提案）`}
        className="inline-flex items-center gap-1.5 rounded-lg border border-brand/30 bg-brand/5 px-2.5 py-1 text-2xs font-medium text-brand transition hover:bg-brand/10 disabled:opacity-60"
      >
        {busy ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
        派发
      </button>
      {error ? (
        <span role="alert" className="text-3xs text-destructive">
          {error}
        </span>
      ) : null}
    </span>
  );
}
