"use client";

import { useCallback, useEffect, useState } from "react";
import { Clock, History, Loader2, RotateCcw, Save, X } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { diffLines, diffStats } from "@/lib/documents/diff";
import { formatRelativeTime } from "@/lib/format";

interface RevisionItem {
  id: string;
  note: string;
  createdAt: number;
  chars: number;
  /** 谁存的这版（团队协作 P1）；旧数据/系统路径没署名的为 null。 */
  author: string | null;
}

/**
 * 版本历史（右侧抽屉）。
 *
 * 三个决定：
 *  1. **列表不带正文**，点开某一条才拉——30 条 × 几十 KB 没必要一次下发；
 *  2. diff 的方向是「版本 → 当前」，所以绿=现在有、红=现在没了。用户点进来
 *     想问的是"这一版和现在差在哪"，不是"这一版自己长什么样"；
 *  3. 回滚要二次确认，并明确告诉用户"会先存一条当前版本"——
 *     可撤回的破坏性操作才敢点。
 */
export function DocHistory({
  docId,
  content,
  updatedAt,
  onRestored,
}: {
  docId: string;
  /** 编辑器里的当前内容（diff 的右侧）。 */
  content: string;
  updatedAt: number;
  onRestored: (doc: { content: string; updatedAt: number }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<RevisionItem[]>([]);
  const [selected, setSelected] = useState<{ id: string; content: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<"save" | "restore" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/documents/${docId}/revisions`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { revisions?: RevisionItem[] };
      setItems(data.revisions ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取历史失败");
    } finally {
      setLoading(false);
    }
  }, [docId]);

  useEffect(() => {
    if (open) void loadList();
  }, [open, loadList]);

  async function openRevision(id: string) {
    setError(null);
    try {
      const res = await fetch(`/api/documents/${docId}/revisions/${id}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { revision?: { id: string; content: string } };
      if (data.revision) setSelected({ id: data.revision.id, content: data.revision.content });
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取版本失败");
    }
  }

  async function saveVersion() {
    const note = window.prompt("给这个版本写个备注（可留空）", "");
    if (note === null) return;
    setBusy("save");
    setError(null);
    try {
      const res = await fetch(`/api/documents/${docId}/revisions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      await loadList();
    } catch (e) {
      setError(e instanceof Error ? e.message : "存版本失败");
    } finally {
      setBusy(null);
    }
  }

  async function restore() {
    if (!selected) return;
    setConfirmRestore(false);
    setBusy("restore");
    setError(null);
    try {
      const res = await fetch(`/api/documents/${docId}/revisions/${selected.id}/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUpdatedAt: updatedAt }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        document?: { content: string; updatedAt: number };
      };
      if (!res.ok || !data.document) throw new Error(data.error ?? `HTTP ${res.status}`);
      onRestored(data.document);
      setSelected(null);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "回滚失败");
    } finally {
      setBusy(null);
    }
  }

  const lines = selected ? diffLines(selected.content, content) : [];
  const stats = diffStats(lines);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground"
      >
        <History className="size-3" />
        历史
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          hideClose
          aria-label="版本历史"
          // 右侧抽屉形态：Dialog 提供 Esc / 滚动锁 / 焦点陷阱，几何在这里覆盖。
          className="left-auto right-0 top-0 flex h-full w-full max-w-xl translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-y-0 border-r-0 p-0 print:hidden data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right"
        >
          <div className="flex items-center justify-between border-b border-foreground/[0.07] px-4 py-3">
            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
              <Clock className="size-3.5 text-muted-foreground" />
              版本历史
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void saveVersion()}
                disabled={busy !== null}
                className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:opacity-50"
              >
                {busy === "save" ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Save className="size-3" />
                )}
                存一个版本
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
                aria-label="关闭"
              >
                <X className="size-3.5" />
              </button>
            </div>
          </div>

            {error ? (
              <p className="border-b border-destructive/20 bg-destructive/[0.06] px-4 py-2 text-[11px] text-destructive">
                {error}
              </p>
            ) : null}

            <div className="grid min-h-0 flex-1 grid-cols-[180px_minmax(0,1fr)]">
              <div className="min-h-0 overflow-y-auto border-r border-foreground/[0.07]">
                {loading ? (
                  <p className="px-3 py-4 text-[11px] text-muted-foreground">读取中…</p>
                ) : items.length === 0 ? (
                  <p className="px-3 py-4 text-[11px] leading-relaxed text-muted-foreground">
                    还没有版本。发布或回滚时会自动存一条，也可以点上面的「存一个版本」。
                  </p>
                ) : (
                  <ul className="divide-y divide-foreground/[0.06]">
                    {items.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => void openRevision(item.id)}
                          className={`block w-full px-3 py-2 text-left transition hover:bg-muted/50 ${
                            selected?.id === item.id ? "bg-foreground/[0.06]" : ""
                          }`}
                        >
                          <div className="truncate text-[11px] font-medium text-foreground">
                            {item.note}
                          </div>
                          <div className="mt-0.5 text-[10px] text-muted-foreground">
                            {item.author ? `${item.author} · ` : ""}
                            {formatRelativeTime(item.createdAt)} · {item.chars} 字
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="min-h-0 overflow-y-auto">
                {selected ? (
                  <>
                    <div className="sticky top-0 flex items-center justify-between gap-2 border-b border-foreground/[0.07] bg-card px-3 py-2 text-[10px] text-muted-foreground">
                      <span>
                        与当前相比：
                        <span className="ml-1 text-emerald-600">+{stats.added}</span>
                        <span className="ml-1 text-destructive">-{stats.removed}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setConfirmRestore(true)}
                        disabled={busy !== null}
                        className="inline-flex items-center gap-1 rounded border border-foreground/12 px-1.5 py-0.5 text-[10px] font-medium text-foreground transition hover:border-foreground/25 disabled:opacity-50"
                      >
                        {busy === "restore" ? (
                          <Loader2 className="size-2.5 animate-spin" />
                        ) : (
                          <RotateCcw className="size-2.5" />
                        )}
                        回滚到此版本
                      </button>
                    </div>
                    <pre className="whitespace-pre-wrap break-words px-3 py-2 font-mono text-[11px] leading-relaxed">
                      {lines.map((line, index) => (
                        <div
                          key={`${index}-${line.kind}`}
                          className={
                            line.kind === "add"
                              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                              : line.kind === "del"
                                ? "bg-destructive/10 text-destructive line-through decoration-destructive/40"
                                : "text-muted-foreground"
                          }
                        >
                          <span className="mr-1 select-none opacity-50">
                            {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
                          </span>
                          {line.text || " "}
                        </div>
                      ))}
                    </pre>
                  </>
                ) : (
                  <p className="px-3 py-6 text-[11px] leading-relaxed text-muted-foreground">
                    选左边一条版本，看它和当前内容的差异。
                  </p>
                )}
              </div>
            </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmRestore}
        onOpenChange={setConfirmRestore}
        title="回滚到这一版？"
        description="当前内容会先存成一条「回滚前」版本，之后想回来还能再滚。"
        confirmLabel="回滚"
        onConfirm={() => void restore()}
      />
    </>
  );
}
