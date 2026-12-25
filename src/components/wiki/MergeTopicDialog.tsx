"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { GitMerge, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/**
 * 主题页合并入口（`主题页重复编译防护与合并方案` §4.6，P1）。
 *
 * 「合并到…」= 人工直接执行：选目标 → 预览来源 / 小节差异 → 确认。
 * 被并页保留为重定向页，随时可撤销（`UnmergeButton`）。
 * 只调两个 API（`/api/wiki/topics/merge|unmerge`），不产提案、不改别人的文档。
 */

interface TopicOption {
  id: string;
  title: string;
  sources: number;
}

interface MergePreview {
  canonical: { id: string; title: string; sources: number; reason: string };
  redirect: { id: string; title: string; sources: number };
  sourceUnion: number;
  newSources: number;
  sharedSources: number;
  newSections: string[];
}

export function MergeTopicDialog({
  fromId,
  fromTitle,
  defaultIntoId,
  label = "合并到…",
  triggerClassName,
}: {
  /** 被并入的页面（当前页 / 体检问题指向的页面）。 */
  fromId: string;
  fromTitle: string;
  /** 体检问题卡片用：已知重复的另一篇，打开即预览。 */
  defaultIntoId?: string;
  label?: string;
  triggerClassName?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [topics, setTopics] = useState<TopicOption[]>([]);
  const [q, setQ] = useState("");
  const [intoId, setIntoId] = useState(defaultIntoId ?? "");
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setPreview(null);
    void (async () => {
      try {
        const res = await fetch(
          `/api/wiki/topics/candidates?exclude=${encodeURIComponent(fromId)}`,
        );
        const data = (await res.json()) as { topics?: TopicOption[]; error?: string };
        if (!alive) return;
        if (!res.ok) throw new Error(data.error ?? "候选主题页加载失败");
        setTopics(data.topics ?? []);
      } catch (error) {
        if (alive) toast.error(error instanceof Error ? error.message : "候选主题页加载失败");
      }
    })();
    return () => {
      alive = false;
    };
  }, [open, fromId]);

  useEffect(() => {
    if (!open || !intoId) {
      setPreview(null);
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const res = await fetch(
          `/api/wiki/topics/merge?from=${encodeURIComponent(fromId)}&into=${encodeURIComponent(intoId)}`,
        );
        const data = (await res.json()) as { preview?: MergePreview; error?: string };
        if (!alive) return;
        if (!res.ok) throw new Error(data.error ?? "预览失败");
        setPreview(data.preview ?? null);
      } catch (error) {
        if (alive) toast.error(error instanceof Error ? error.message : "预览失败");
      }
    })();
    return () => {
      alive = false;
    };
  }, [open, fromId, intoId]);

  async function confirm(): Promise<void> {
    if (!intoId) return;
    setBusy(true);
    try {
      const res = await fetch("/api/wiki/topics/merge", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fromDocId: fromId, intoDocId: intoId }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "合并失败");
      toast.success("已合并，可在目标页撤销");
      setOpen(false);
      router.push(`/docs/${intoId}`);
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "合并失败");
    } finally {
      setBusy(false);
    }
  }

  const filtered = q
    ? topics.filter((topic) => topic.title.toLowerCase().includes(q.trim().toLowerCase()))
    : topics;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" className={cn(TRIGGER_CLASS, triggerClassName)}>
          <GitMerge className="size-3" aria-hidden />
          {label}
        </button>
      </DialogTrigger>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>合并主题页</DialogTitle>
          <DialogDescription>
            把《{fromTitle}》并入另一篇同源主题页。来源、标签取并集，正文按「结论 / 依据 / 待确认 /
            相关主题」四节合并；被并页保留为重定向，可随时撤销。
          </DialogDescription>
        </DialogHeader>

        <div className="mt-3 space-y-2">
          <input
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder="按标题筛选…"
            className="w-full rounded-lg border border-foreground/12 bg-background/60 px-2 py-1.5 text-xs text-foreground outline-none focus:border-brand/40"
          />
          <div className="max-h-44 space-y-1 overflow-y-auto pr-1">
            {filtered.length === 0 ? (
              <p className="py-4 text-center text-2xs text-muted-foreground">
                没有可合并的主题页（需要另一篇已转正的主题页）。
              </p>
            ) : (
              filtered.map((topic) => (
                <button
                  key={topic.id}
                  type="button"
                  onClick={() => setIntoId(topic.id)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-lg border px-2 py-1.5 text-left text-xs transition",
                    topic.id === intoId
                      ? "border-brand/50 bg-brand/10 text-foreground"
                      : "border-foreground/10 bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground",
                  )}
                >
                  <span className="min-w-0 truncate">{topic.title}</span>
                  <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
                    来源 {topic.sources}
                  </span>
                </button>
              ))
            )}
          </div>

          {preview ? (
            <div className="rounded-lg border border-foreground/10 bg-muted/40 px-3 py-2 text-2xs leading-relaxed text-muted-foreground">
              <p>
                主页面《{preview.canonical.title}》（来源 {preview.canonical.sources} 篇）←
                并入《{preview.redirect.title}》（来源 {preview.redirect.sources} 篇）
              </p>
              <p>
                合并后来源 {preview.sourceUnion} 篇（新增 {preview.newSources} / 重合{" "}
                {preview.sharedSources}）；标签与置顶一并继承。
              </p>
              <p>
                补充小节：
                {preview.newSections.length > 0 ? preview.newSections.join("、") : "无缺失小节（只做段落去重）"}
              </p>
            </div>
          ) : (
            <p className="text-2xs text-muted-foreground">选一个目标主题页查看合并预览。</p>
          )}
        </div>

        <DialogFooter>
          <button
            type="button"
            className="rounded-lg border border-foreground/12 bg-background/60 px-3 py-1.5 text-xs text-muted-foreground transition hover:border-foreground/25"
            onClick={() => setOpen(false)}
            disabled={busy}
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy || !intoId}
            onClick={() => void confirm()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-xs font-medium text-background transition hover:opacity-90 disabled:opacity-50"
          >
            {busy ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <GitMerge className="size-3" aria-hidden />}
            确认合并
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 撤销合并：恢复目标页的合并前正文，并让被并页重新进入导航。 */
export function UnmergeButton({ docId, title }: { docId: string; title: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function run(): Promise<void> {
    setBusy(true);
    try {
      const res = await fetch("/api/wiki/topics/unmerge", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ docId }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "撤销合并失败");
      toast.success(`已撤销合并：《${title}》恢复为独立主题页`);
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "撤销合并失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void run()}
      className={cn(TRIGGER_CLASS, "disabled:opacity-50")}
      title="用合并前的版本恢复主题页正文"
    >
      <RotateCcw className="size-3" aria-hidden />
      撤销合并
    </button>
  );
}

const TRIGGER_CLASS =
  "inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground";
