"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Link2, Loader2, X } from "lucide-react";
import { toast } from "sonner";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/**
 * 「剪藏」入口 + 弹窗（docs/05-对话与Agent/外部上下文源方案.md P0）。
 *
 * 动线：/docs 页头「剪藏」→ 输 URL → 服务端抓取提取 → Inbox 草稿 →
 * 直达草稿阅读页。重复剪藏同一 URL 返回既有文档（幂等），toast 说明。
 * 草稿不进主列表与 AI 上下文——签收（移出草稿）才转正，弹窗里说清楚。
 *
 * 可感知：抓取期间弹窗不关，输入区换成"文章形状"的骨架占位（标题条 /
 * 出处行 / 段落行，shimmer 同 BlockPending）。成功后先切「已剪藏《标题》
 * · 正在打开草稿…」再 push——目标页 loading.tsx 的骨架接住下一拍，
 * 形成 弹窗骨架 → 页骨架 → 正文 的三段连续反馈，中间没有空白帧。
 */
type Phase = "idle" | "clipping" | "done";

export function WikiClipButton({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="剪藏网页进收件箱（签收后才进主列表）"
        className={cn(
          "inline-flex items-center gap-1 rounded-lg border border-foreground/12 bg-background/60 px-2 py-1.5 text-xs text-foreground transition hover:border-foreground/25",
          className,
        )}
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
  const [phase, setPhase] = useState<Phase>("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [result, setResult] = useState<{ title: string; duplicated: boolean } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // 抓取计时：超过 3 秒才显示秒数——短等待不需要制造焦虑（同 ThinkingIndicator）。
  useEffect(() => {
    if (phase !== "clipping") return;
    const timer = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [phase]);

  // 卸载（路由提交 / 用户关闭）时中断在途请求，避免请求悬挂。
  useEffect(() => () => abortRef.current?.abort(), []);

  const submit = async () => {
    if (!url.trim() || phase !== "idle") return;
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase("clipping");
    setErrorMsg(null);
    setSeconds(0);
    try {
      const res = await fetch("/api/wiki/clip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
        signal: controller.signal,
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
      // 先预热目标页（dynamic 路由会预取到 loading.tsx 边界），再切成功态、
      // push。弹窗停在成功画面直到新页面提交，避免"关窗后旧页面冻结"的空窗。
      router.prefetch(`/docs/${data.docId}`);
      setResult({
        title: data.title?.trim() || "未命名文档",
        duplicated: Boolean(data.duplicated),
      });
      setPhase("done");
      router.push(`/docs/${data.docId}`);
    } catch (e) {
      if (controller.signal.aborted) {
        setPhase("idle"); // 用户取消：静默回到输入态，URL 保留
        return;
      }
      setErrorMsg(e instanceof Error ? e.message : "剪藏失败");
      setPhase("idle");
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  // 抓取中只允许"取消"（中断请求），不允许直接关窗——关掉会让人以为没生效。
  const closable = phase === "idle";

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && closable) onClose();
      }}
    >
      <DialogContent hideClose className="max-w-md" aria-label="剪藏网页">
        <div className="flex items-center justify-between">
          <DialogTitle className="text-sm font-semibold">剪藏网页</DialogTitle>
          <button
            type="button"
            onClick={() => {
              if (closable) onClose();
            }}
            disabled={!closable}
            className="rounded p-1 text-muted-foreground transition hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        {phase === "idle" ? (
          <>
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
              disabled={!url.trim()}
              onClick={() => void submit()}
              className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-primary py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              剪藏进收件箱
            </button>
          </>
        ) : null}

        {phase === "clipping" ? (
          <div className="mt-3">
            <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
              <Link2 className="size-3 shrink-0" aria-hidden />
              <span className="truncate">{url}</span>
            </div>

            {/* 文章形状的占位：不假装知道最终内容，只表达"正在把一篇正文搬进来"。 */}
            <div className="mt-3 rounded-xl border border-foreground/10 bg-background/40 p-4">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
                <span role="status">
                  {seconds >= 6
                    ? "页面较大或较慢，仍在提取正文…"
                    : "正在抓取与提取正文…"}
                </span>
                {seconds >= 3 ? (
                  <span
                    className="font-mono text-3xs text-muted-foreground/70"
                    aria-hidden
                  >
                    已等待 {seconds}s
                  </span>
                ) : null}
              </div>
              <div className="mt-3 space-y-2" aria-hidden>
                <div className="shimmer h-5 w-3/4 animate-shimmer rounded" />
                <div className="shimmer h-2.5 w-2/5 animate-shimmer rounded" />
                <div className="space-y-2 pt-2">
                  <div className="shimmer h-2.5 w-full animate-shimmer rounded" />
                  <div className="shimmer h-2.5 w-[92%] animate-shimmer rounded" />
                  <div className="shimmer h-2.5 w-full animate-shimmer rounded" />
                  <div className="shimmer h-2.5 w-[78%] animate-shimmer rounded" />
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="mt-4 w-full rounded-xl border border-foreground/12 py-2 text-sm text-foreground transition hover:border-foreground/25"
            >
              取消
            </button>
          </div>
        ) : null}

        {phase === "done" && result ? (
          <div className="mt-6 pb-2 text-center">
            <CheckCircle2 className="mx-auto size-8 text-brand" aria-hidden />
            <p className="mt-2 text-sm font-medium text-foreground">
              {result.duplicated ? "已找到既有剪藏" : "已剪藏"}《{result.title}》
            </p>
            <p className="mt-1 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="size-3 animate-spin" aria-hidden />
              正在打开草稿…
            </p>
            <p className="mt-1 text-2xs text-muted-foreground">
              它已在收件箱里，签收后才进主列表与 AI 上下文
            </p>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
