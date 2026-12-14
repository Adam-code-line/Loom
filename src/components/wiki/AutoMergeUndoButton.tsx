"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 撤销一条自动并入（主流程审查 M11）：两列同步移除，只认自动名册里的 id。
 *
 * 撤销不阻止再次自动并入——标签仍唯一匹配时，下一次自动整理会重新补回；
 * 真正不想归入时请调整标签。文案在处理中 / 失败时如实反馈，不静默。
 */
export function AutoMergeUndoButton({
  topicId,
  sourceDocId,
}: {
  topicId: string;
  sourceDocId: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function undo() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/wiki/sources/undo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ topicId, sourceDocId }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "撤销失败，请稍后重试");
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={undo}
      disabled={busy}
      title={error ?? "只撤销自动补入的来源；标签仍唯一匹配时，下次自动整理会再次并入"}
      className={`text-3xs underline-offset-2 transition hover:underline disabled:opacity-60 ${
        error ? "text-destructive" : "text-muted-foreground hover:text-foreground"
      }`}
    >
      {busy ? "撤销中…" : error ? "撤销失败" : "撤销"}
    </button>
  );
}
