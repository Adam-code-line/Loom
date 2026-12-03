"use client";

import { useState } from "react";
import {
  Check,
  ChevronDown,
  ExternalLink,
  Globe2,
  Link2,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { mascotSend } from "@/lib/mascot/store";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/**
 * 发布成只读分享链接（收进单个「分享」按钮 + 弹出面板）。
 *
 * 两个必须保持的行为：
 *  - 第一次发布生成 shareId，之后**复用同一个**（链接换 id 等于让旧链接失效）；
 *  - 每次发布都会用当前内容覆盖快照——"重新发布"就该是这个语义。
 *
 * 为什么收成菜单：原来"分享页 / 复制 / 重新发布"三个按钮横着排，
 * 发布前只有一个可用、发布后三个挤在一起——低频动作不值得常驻顶栏。
 * P3 起面板换 Radix Popover（Esc / 外点 / 焦点归还由原语提供），
 * 失败反馈走 sonner toast。发布后本页不刷新：`shareId` 存本地就够了，
 * 页面内容没有变。
 */

const CHIP =
  "inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground";
const ITEM =
  "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-foreground transition hover:bg-muted/60 disabled:cursor-wait disabled:opacity-50";

export function DocShare({ id, shareId }: { id: string; shareId?: string }) {
  const [current, setCurrent] = useState(shareId);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);

  async function publish() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/documents/${id}/publish`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { shareId?: string; error?: string };
      if (!res.ok || !data.shareId) throw new Error(data.error ?? `HTTP ${res.status}`);
      mascotSend("PUBLISH_OK");
      setCurrent(data.shareId);
      setOpen(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "发布失败");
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
      toast.error("复制失败，请手动复制链接");
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={CHIP}>
          <Globe2 className="size-3" />
          分享
          <ChevronDown className={`size-3 opacity-60 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      </PopoverTrigger>

      <PopoverContent className="w-48 space-y-0.5 p-1">
        {current ? (
          <>
            <a
              href={`/p/${current}`}
              target="_blank"
              onClick={() => setOpen(false)}
              className={ITEM}
            >
              <ExternalLink className="size-3 text-muted-foreground" />
              打开分享页
            </a>
            <button type="button" onClick={() => void copy()} className={ITEM}>
              {copied ? (
                <Check className="size-3 text-success" />
              ) : (
                <Link2 className="size-3 text-muted-foreground" />
              )}
              {copied ? "已复制" : "复制链接"}
            </button>
            <button
              type="button"
              onClick={() => void publish()}
              disabled={busy}
              className={ITEM}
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
            onClick={() => void publish()}
            disabled={busy}
            title="发布成只读链接，任何人可通过链接查看当时的快照"
            className={ITEM}
          >
            {busy ? (
              <Loader2 className="size-3 animate-spin text-muted-foreground" />
            ) : (
              <Globe2 className="size-3 text-muted-foreground" />
            )}
            发布为只读链接
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}
