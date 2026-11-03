"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, Globe2, Loader2, RefreshCw } from "lucide-react";

/**
 * 发布成只读分享链接。
 *
 * 两个行为与工件发布保持一致（`/api/publish`）：
 *  - 第一次发布生成 shareId，之后**复用同一个**（链接换 id 等于让旧链接失效）；
 *  - 每次发布都会用当前内容覆盖快照——"重新发布"就该是这个语义。
 *
 * 发布后本页不刷新：`shareId` 存在本地就够了，页面内容没有变。
 */
export function DocShare({ id, shareId }: { id: string; shareId?: string }) {
  const [current, setCurrent] = useState(shareId);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function publish() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/documents/${id}/publish`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { shareId?: string; error?: string };
      if (!res.ok || !data.shareId) throw new Error(data.error ?? `HTTP ${res.status}`);
      setCurrent(data.shareId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "发布失败");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!current) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/p/${current}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setError("复制失败，请手动复制链接");
    }
  }

  return (
    <div className="flex items-center gap-1">
      {error ? (
        <span className="mr-1 max-w-32 truncate text-[11px] text-destructive" title={error}>
          {error}
        </span>
      ) : null}

      {current ? (
        <>
          <Link
            href={`/p/${current}`}
            target="_blank"
            className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-foreground shadow-panel transition hover:border-foreground/25"
          >
            <Globe2 className="size-3" />
            分享页
          </Link>
          <button
            type="button"
            onClick={() => void copy()}
            className="rounded-md px-1.5 py-1 text-[11px] text-muted-foreground transition hover:text-foreground"
            title="复制链接"
          >
            {copied ? <Check className="size-3 text-emerald-600" /> : "复制"}
          </button>
        </>
      ) : null}

      <button
        type="button"
        onClick={() => void publish()}
        disabled={busy}
        title={current ? "用当前内容重新发布（链接不变）" : "发布成只读链接"}
        className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:cursor-wait disabled:opacity-50"
      >
        {busy ? (
          <Loader2 className="size-3 animate-spin" />
        ) : current ? (
          <RefreshCw className="size-3" />
        ) : (
          <Globe2 className="size-3" />
        )}
        {current ? "重新发布" : "发布"}
      </button>
    </div>
  );
}
