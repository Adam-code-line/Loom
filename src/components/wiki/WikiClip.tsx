"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Link2, Loader2, X } from "lucide-react";
import { toast } from "sonner";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

/**
 * 「剪藏」入口 + 弹窗（docs/外部上下文源方案.md P0）。
 *
 * 动线：/docs 页头「剪藏」→ 输 URL → 服务端抓取提取 → Inbox 草稿 →
 * 直达草稿阅读页。重复剪藏同一 URL 返回既有文档（幂等），toast 说明。
 * 草稿不进主列表与 AI 上下文——签收（移出草稿）才转正，弹窗里说清楚。
 */
export function WikiClipButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="剪藏网页进收件箱（签收后才进主列表）"
        className="inline-flex items-center gap-1 rounded-lg border border-foreground/12 bg-background/60 px-2 py-1.5 text-xs text-foreground transition hover:border-foreground/25"
      >
        <Link2 className="size-3.5" aria-hidden />
        剪藏
      </button>
      {open ? <WikiClipDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function WikiClipDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const submit = async () => {
    if (!url.trim() || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/wiki/clip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = (await res.json().catch(() => null)) as
        | { docId?: string; title?: string; duplicated?: boolean; error?: string }
        | null;
      if (!res.ok || !data?.docId) {
        throw new Error(data?.error ?? `剪藏失败（HTTP ${res.status}）`);
      }
      if (data.duplicated) {
        toast.info("这篇已经剪藏过，带你去既有文档");
      }
      onClose();
      router.push(`/docs/${data.docId}`);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "剪藏失败");
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent hideClose className="max-w-md" aria-label="剪藏网页">
        <div className="flex items-center justify-between">
          <DialogTitle className="text-sm font-semibold">剪藏网页</DialogTitle>
          <button
            type="button"
            onClick={() => {
              if (!busy) onClose();
            }}
            className="rounded p-1 text-muted-foreground transition hover:text-foreground"
            aria-label="关闭"
          >
            <X className="size-4" />
          </button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          抓取正文存为<b className="text-foreground">收件箱草稿</b>（带原文出处链接）；
          你审阅并移出草稿后，它才进入主列表与 AI 上下文。
        </p>
        <input
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
          placeholder="https://example.com/article"
          autoFocus
          className="mt-3 w-full rounded-lg border border-foreground/12 bg-background/60 px-2.5 py-2 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60"
        />
        {errorMsg ? <p className="mt-2 text-xs text-destructive">{errorMsg}</p> : null}
        <button
          type="button"
          disabled={!url.trim() || busy}
          onClick={() => void submit()}
          className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-primary py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
          {busy ? "正在抓取与提取正文…" : "剪藏进收件箱"}
        </button>
      </DialogContent>
    </Dialog>
  );
}