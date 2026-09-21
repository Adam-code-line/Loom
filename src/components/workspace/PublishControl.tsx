"use client";

import { useState } from "react";
import { Check, Copy, ExternalLink, Rocket } from "lucide-react";

import { flushArtifact } from "@/lib/artifacts/store";

/**
 * 顶栏的「发布」控件。
 *
 * 两个容易踩的坑，都在这里处理掉：
 *
 * 1. **发布前必须先 flush**。工件的保存是 400ms 防抖的，
 *    用户改完最后一个字立刻点发布，很可能这次改动还没发出去；
 *    那样服务端会拿旧内容生成快照，用户看到的分享页"少了一句"却没有任何提示。
 *    所以先 await flushArtifact，再调发布接口。
 *
 * 2. **重复发布复用同一个链接**。发布成功后展示的是可复制的绝对地址，
 *    而不是一个需要用户自己拼的 id；再点一次是"就地更新"，
 *    链接不变——这一点由服务端保证（见 /api/publish）。
 */
export function PublishControl({ artifactId }: { artifactId: string }) {
  const [busy, setBusy] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function publish() {
    setBusy(true);
    setError(null);
    setCopied(false);

    await flushArtifact(artifactId);

    try {
      const res = await fetch("/api/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ artifactId }),
      });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setError(data.error ?? `发布失败（HTTP ${res.status}）`);
        return;
      }
      // 存绝对地址：用户可能的用途是发给别人，相对路径对他没有意义。
      setShareUrl(`${window.location.origin}${data.url}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="flex items-center gap-2">
      {shareUrl ? (
        <div className="hidden items-center gap-1 rounded-lg border border-foreground/12 bg-card pl-2 shadow-panel md:flex">
          <a
            href={shareUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex max-w-[220px] items-center gap-1 truncate text-[11px] text-muted-foreground transition hover:text-foreground"
            title="在新标签页打开分享页"
          >
            <ExternalLink className="size-3 shrink-0" />
            <span className="truncate">{shareUrl.replace(/^https?:\/\//, "")}</span>
          </a>
          <button
            type="button"
            onClick={copy}
            title="复制分享链接"
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-foreground transition hover:bg-secondary"
          >
            {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
            {copied ? "已复制" : "复制"}
          </button>
        </div>
      ) : null}

      <button
        type="button"
        onClick={publish}
        disabled={busy}
        title={shareUrl ? "重新发布（链接不变）" : "生成一个只读分享链接"}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-foreground/12 bg-card px-3 py-1.5 text-xs font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:cursor-wait disabled:opacity-60"
      >
        <Rocket className="size-3.5" />
        {busy ? "发布中…" : shareUrl ? "重新发布" : "发布"}
      </button>

      {error ? (
        <span
          className="hidden max-w-[200px] truncate text-[11px] text-destructive lg:inline"
          title={error}
        >
          {error}
        </span>
      ) : null}
    </div>
  );
}
