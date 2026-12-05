"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RotateCcw, Trash2 } from "lucide-react";

/**
 * 失效提案列表（优化建议 §3.4 / §3.7，B2）。
 *
 * stale / superseded 原本是"只能看、没有出口"的终态：用户看到提示也无法处理。
 * 这里给两个出口：
 *   - **基于最新版重跑**：用原任务的 kind / 目标 / 作用域再跑一次；
 *   - **清理失效提案**：手动删掉自己的全部 stale / superseded（自动巡检另有 30 天保留期）。
 */
export interface StaleProposalItem {
  id: string;
  kindLabel: string;
  title: string;
  timeLabel: string;
}

export function StaleProposalList({ items }: { items: StaleProposalItem[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function rerun(id: string) {
    setBusy(id);
    setNotice(null);
    try {
      const res = await fetch(`/api/agent/proposals/${id}/rerun`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setNotice("已用原任务配置重新派发，新提案会出现在待签收。");
      router.refresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "重跑失败");
    } finally {
      setBusy(null);
    }
  }

  async function cleanup() {
    setBusy("cleanup");
    setNotice(null);
    try {
      const res = await fetch("/api/agent/proposals/cleanup", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string; deleted?: number };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setNotice(`已清理 ${data.deleted ?? 0} 条失效提案。`);
      router.refresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "清理失败");
    } finally {
      setBusy(null);
    }
  }

  if (items.length === 0) return null;

  return (
    <section>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-foreground">失效提案</h2>
          <p className="mt-0.5 text-3xs text-muted-foreground">
            目标文档已有新版本或已被撤权，提案无法再应用。可基于最新版重跑，或直接清理。
          </p>
        </div>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void cleanup()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-foreground/12 bg-card px-2.5 py-1 text-2xs text-muted-foreground transition hover:border-destructive/40 hover:text-destructive disabled:opacity-60"
        >
          {busy === "cleanup" ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <Trash2 className="size-3" />
          )}
          清理失效提案
        </button>
      </div>

      {notice ? (
        <p className="mt-2 rounded-lg border border-foreground/12 bg-muted/40 px-3 py-2 text-xs text-foreground">
          {notice}
        </p>
      ) : null}

      <ul className="mt-2 space-y-2">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex items-center justify-between gap-3 rounded-xl border border-foreground/10 bg-card px-3 py-2"
          >
            <div className="min-w-0">
              <p className="flex items-baseline gap-2">
                <span className="rounded border border-foreground/12 px-1.5 py-0.5 text-3xs text-muted-foreground">
                  {item.kindLabel}
                </span>
                <span className="truncate text-xs text-foreground">{item.title}</span>
              </p>
              <p className="mt-0.5 text-3xs text-muted-foreground/70">{item.timeLabel}</p>
            </div>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void rerun(item.id)}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-foreground/12 px-2.5 py-1 text-2xs text-foreground transition hover:border-brand/40 hover:text-brand disabled:opacity-60"
            >
              {busy === item.id ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <RotateCcw className="size-3" />
              )}
              基于最新版重跑
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
