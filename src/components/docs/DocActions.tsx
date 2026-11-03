"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FileCheck2, Loader2, Trash2 } from "lucide-react";

/**
 * 文档页的两个动作：把草稿正式化、删除。
 *
 * 「正式化」只改一个布尔（`inbox: false`），但它决定这份文档是否出现在
 * `/docs` 的主列表里——草稿区是"每个会话一份的收集篮"，主列表才是用户读过、
 * 认过的稿子（决策 #1）。没有任何内容复制，所以随时可以改回去。
 *
 * 删除后主动 `router.push("/docs")`：留在原地会看到一份已经不存在的文档
 * （RSC 重新取数得先 RSC 报 notFound，多一次无谓的往返）。
 */
export function DocActions({
  id,
  inbox,
  title,
}: {
  id: string;
  inbox: boolean;
  title: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<"promote" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function promote() {
    if (busy) return;
    setBusy("promote");
    setError(null);
    try {
      const res = await fetch(`/api/documents/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inbox: false }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (busy) return;
    if (!window.confirm(`删除文档「${title}」？该操作不可撤销。`)) return;
    setBusy("delete");
    setError(null);
    try {
      const res = await fetch(`/api/documents/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      router.push("/docs");
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败");
      setBusy(null);
    }
  }

  return (
    <div className="flex items-center gap-1">
      {error ? (
        <span className="mr-1 max-w-40 truncate text-[11px] text-destructive" title={error}>
          {error}
        </span>
      ) : null}

      {inbox ? (
        <button
          type="button"
          onClick={() => void promote()}
          disabled={busy !== null}
          title="把这份草稿移到文档主列表"
          className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:cursor-wait disabled:opacity-50"
        >
          {busy === "promote" ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <FileCheck2 className="size-3" />
          )}
          移出草稿
        </button>
      ) : null}

      <button
        type="button"
        onClick={() => void remove()}
        disabled={busy !== null}
        title="删除这份文档"
        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive disabled:cursor-wait disabled:opacity-50"
      >
        {busy === "delete" ? (
          <Loader2 className="size-3 animate-spin" />
        ) : (
          <Trash2 className="size-3" />
        )}
        删除
      </button>
    </div>
  );
}
