"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Check,
  ChevronDown,
  ExternalLink,
  Globe2,
  Link2,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { mascotSend } from "@/lib/mascot/store";

/**
 * 发布成只读分享链接（收进单个「分享」按钮 + 弹出菜单）。
 *
 * 两个行为与工件发布保持一致（`/api/publish`）：
 *  - 第一次发布生成 shareId，之后**复用同一个**（链接换 id 等于让旧链接失效）；
 *  - 每次发布都会用当前内容覆盖快照——"重新发布"就该是这个语义。
 *
 * 为什么收成菜单：原来"分享页 / 复制 / 重新发布"三个按钮横着排，
 * 发布前只有一个可用、发布后三个挤在一起——低频动作不值得常驻顶栏。
 * 一个按钮弹出全部，与旁边的「⋯」菜单同一套交互（遮罩 + Esc，见 InsertBlockMenu）。
 * 发布后本页不刷新：`shareId` 存本地就够了，页面内容没有变。
 */

const CHIP =
  "inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground";
const ITEM =
  "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition";

export function DocShare({ id, shareId }: { id: string; shareId?: string }) {
  const [current, setCurrent] = useState(shareId);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  // Esc 关闭：菜单里有跳转链接，键盘要有出口（与 InsertBlockMenu 同一规矩）。
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  async function publish() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/documents/${id}/publish`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { shareId?: string; error?: string };
      if (!res.ok || !data.shareId) throw new Error(data.error ?? `HTTP ${res.status}`);
      mascotSend("PUBLISH_OK");
      setCurrent(data.shareId);
      setOpen(false);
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
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={CHIP}
      >
        <Globe2 className="size-3" />
        分享
        <ChevronDown className={`size-3 opacity-60 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open ? (
        <>
          {/* 遮罩是铺满视口的按钮而不是监听 document 点击：少一个 effect，
              也不会误关掉同一次点击刚打开的菜单（InsertBlockMenu 的老办法）。 */}
          <button
            type="button"
            aria-label="关闭菜单"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-10 cursor-default"
          />
          <div
            role="menu"
            className="absolute right-0 top-full z-20 mt-1 w-44 space-y-0.5 rounded-lg border border-foreground/12 bg-card p-1 shadow-panel-lg"
          >
            {error ? (
              <div className="max-w-40 truncate px-2.5 py-1 text-[11px] text-destructive" title={error}>
                {error}
              </div>
            ) : null}

            {current ? (
              <>
                <a
                  role="menuitem"
                  href={`/p/${current}`}
                  target="_blank"
                  onClick={() => setOpen(false)}
                  className={`${ITEM} text-foreground hover:bg-muted/60`}
                >
                  <ExternalLink className="size-3 text-muted-foreground" />
                  打开分享页
                </a>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void copy()}
                  className={`${ITEM} text-foreground hover:bg-muted/60`}
                >
                  {copied ? (
                    <Check className="size-3 text-emerald-600" />
                  ) : (
                    <Link2 className="size-3 text-muted-foreground" />
                  )}
                  {copied ? "已复制" : "复制链接"}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void publish()}
                  disabled={busy}
                  className={`${ITEM} text-foreground hover:bg-muted/60 disabled:cursor-wait disabled:opacity-50`}
                >
                  {busy ? (
                    <Loader2 className="size-3 animate-spin text-muted-foreground" />
                  ) : (
                    <RefreshCw className="size-3 text-muted-foreground" />
                  )}
                  重新发布（覆盖快照）
                </button>
              </>
            ) : (
              <button
                type="button"
                role="menuitem"
                onClick={() => void publish()}
                disabled={busy}
                title="发布成只读链接，任何人可通过链接查看当时的快照"
                className={`${ITEM} text-foreground hover:bg-muted/60 disabled:cursor-wait disabled:opacity-50`}
              >
                {busy ? (
                  <Loader2 className="size-3 animate-spin text-muted-foreground" />
                ) : (
                  <Globe2 className="size-3 text-muted-foreground" />
                )}
                发布为只读链接
              </button>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
