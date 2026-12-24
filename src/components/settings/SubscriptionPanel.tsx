"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw, Rss, Trash2 } from "lucide-react";

/**
 * 订阅源面板（批 6 A6）。
 *
 * 只做四件事：新增并立即同步一次 / 启停 / 手动重试 / 取消订阅。
 * 同步结果（新建几条草稿、重复几条）如实显示——静默的"订阅了但没进来"
 * 比报错更难排查。
 */

export interface SubscriptionView {
  id: string;
  url: string;
  title: string;
  enabled: boolean;
  lastFetchedAt: string | null;
  lastError: string | null;
  failureCount: number;
}

export function SubscriptionPanel({ initial }: { initial: SubscriptionView[] }) {
  const router = useRouter();
  const [items, setItems] = useState(initial);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function add(): Promise<void> {
    const value = url.trim();
    if (!value) return;
    setBusy("add");
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/inbox/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: value }),
      });
      const data = (await res.json().catch(() => null)) as
        | { error?: string; result?: { created: number; duplicates: number; error?: string } }
        | null;
      if (!res.ok) throw new Error(data?.error ?? "订阅失败");
      const result = data?.result;
      setNotice(
        result
          ? result.error
            ? `已订阅，但首次同步失败（${result.error}）；稍后会自动重试。`
            : `已订阅：新增 ${result.created} 篇草稿，重复跳过 ${result.duplicates} 篇。`
          : "已订阅。",
      );
      setUrl("");
      router.refresh();
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "订阅失败");
    } finally {
      setBusy(null);
    }
  }

  async function reload(): Promise<void> {
    const res = await fetch("/api/inbox/subscriptions", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json().catch(() => null)) as { subscriptions?: SubscriptionView[] } | null;
    if (data?.subscriptions) setItems(data.subscriptions);
  }

  async function patch(id: string, body: Record<string, unknown>, message: string): Promise<void> {
    setBusy(id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/inbox/subscriptions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...body }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error ?? "操作失败");
      }
      setNotice(message);
      router.refresh();
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(null);
    }
  }

  async function remove(id: string): Promise<void> {
    setBusy(id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/inbox/subscriptions?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error ?? "取消失败");
      }
      setItems((prev) => prev.filter((item) => item.id !== id));
      setNotice("已取消订阅（已入库的草稿不受影响）。");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "取消失败");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
      <h2 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
        <Rss className="size-3.5 text-brand" />
        订阅源（RSS / Atom）
      </h2>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
        订阅的更新会自动进入收件箱草稿（去重按条目链接，同一条目只进一次）。
        只写草稿、不自动转正；更新每 15 分钟检查一次，连续失败 5 次后暂停，可在这里手动重试。
      </p>

      <form
        className="mt-3 flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <input
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://example.com/feed.xml"
          className="min-w-0 flex-1 rounded-lg border border-foreground/12 bg-background/60 px-2.5 py-1.5 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60"
        />
        <button
          type="submit"
          disabled={busy === "add" || !url.trim()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-2xs font-medium text-background transition hover:opacity-90 disabled:opacity-60"
        >
          {busy === "add" ? <Loader2 className="size-3 animate-spin" /> : <Rss className="size-3" />}
          订阅
        </button>
      </form>

      {notice ? <p className="mt-2 text-2xs text-muted-foreground">{notice}</p> : null}
      {error ? (
        <p role="alert" className="mt-2 text-2xs text-destructive">
          {error}
        </p>
      ) : null}

      <ul className="mt-4 divide-y divide-foreground/[0.06] overflow-hidden rounded-xl border border-foreground/10">
        {items.length === 0 ? (
          <li className="px-3 py-4 text-center text-2xs text-muted-foreground">
            还没有订阅源。粘一个 RSS / Atom 地址就能开始。
          </li>
        ) : (
          items.map((item) => (
            <li key={item.id} className="px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                  {item.title || item.url}
                </span>
                <span
                  className={`shrink-0 text-3xs ${
                    item.enabled ? "text-muted-foreground" : "text-muted-foreground/60"
                  }`}
                >
                  {item.enabled ? "已启用" : "已暂停"}
                  {item.failureCount > 0 ? ` · 连续失败 ${item.failureCount} 次` : ""}
                </span>
                <button
                  type="button"
                  disabled={busy === item.id}
                  onClick={() =>
                    void patch(
                      item.id,
                      { enabled: !item.enabled },
                      item.enabled ? "已暂停自动同步。" : "已恢复自动同步。",
                    )
                  }
                  className="shrink-0 rounded border border-foreground/12 px-1.5 py-0.5 text-3xs text-muted-foreground transition hover:border-brand/40 hover:text-foreground"
                >
                  {item.enabled ? "暂停" : "启用"}
                </button>
                <button
                  type="button"
                  disabled={busy === item.id}
                  onClick={() => void patch(item.id, { retry: true }, "已重置失败计数，下轮同步会重试。")}
                  title="清零失败计数，下一轮同步立即重试"
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-foreground/12 px-1.5 py-0.5 text-3xs text-muted-foreground transition hover:border-brand/40 hover:text-foreground"
                >
                  <RefreshCw className="size-2.5" />
                  重试
                </button>
                <button
                  type="button"
                  disabled={busy === item.id}
                  onClick={() => void remove(item.id)}
                  title="取消订阅（已入库草稿保留）"
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-foreground/12 px-1.5 py-0.5 text-3xs text-muted-foreground transition hover:border-destructive/50 hover:text-destructive"
                >
                  <Trash2 className="size-2.5" />
                  取消
                </button>
              </div>
              <p className="mt-0.5 truncate text-3xs text-muted-foreground/70">{item.url}</p>
              {item.lastError ? (
                <p className="mt-0.5 text-3xs text-warning">最近失败：{item.lastError}</p>
              ) : item.lastFetchedAt ? (
                <p className="mt-0.5 text-3xs text-muted-foreground/70">
                  最近同步：{new Date(item.lastFetchedAt).toLocaleString()}
                </p>
              ) : (
                <p className="mt-0.5 text-3xs text-muted-foreground/70">尚未同步</p>
              )}
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
