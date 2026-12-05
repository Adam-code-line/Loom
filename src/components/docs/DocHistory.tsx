"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  FileDiff,
  History,
  Loader2,
  RotateCcw,
  Save,
  X,
} from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Markdown } from "@/lib/chat/markdown";
import {
  collapseDiff,
  diffChangeCount,
  diffLines,
  diffStats,
  diffWords,
  type WordSegment,
} from "@/lib/documents/diff";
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
 * 六个决定：
 *  1. **列表不带正文**，点开某一条才拉——30 条 × 几十 KB 没必要一次下发；
 *  2. diff 的方向是「版本 → 当前」，所以绿=现在有、红=现在没了。用户点进来
 *     想问的是"这一版和现在差在哪"，不是"这一版自己长什么样"；
 *  3. 回滚要二次确认，并明确告诉用户"会先存一条当前版本"——
 *     可撤回的破坏性操作才敢点；
 *  4. 未改动段折叠（上下文 3 行）+ 改动跳转，长文也能定位；
 *  5. 行内词级高亮：改几个字时不用在两条整行里找不同；
 *  6. 备注用抽屉内联输入，不再弹 window.prompt。
 */
export function DocHistory({
  docId,
  content,
  updatedAt,
  dirty = false,
  onRestored,
}: {
  docId: string;
  /** 编辑器里的当前内容（diff 的右侧）。 */
  content: string;
  updatedAt: number;
  /** 有未落库改动：回滚确认里要明确说"会丢失"。 */
  dirty?: boolean;
  onRestored: (doc: { content: string; updatedAt: number }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<RevisionItem[]>([]);
  const [selected, setSelected] = useState<{ id: string; content: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<"save" | "restore" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [viewMode, setViewMode] = useState<"diff" | "preview">("diff");
  const [expandedGaps, setExpandedGaps] = useState<Set<string>>(new Set());
  const diffRef = useRef<HTMLPreElement>(null);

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
      if (data.revision) {
        setSelected({ id: data.revision.id, content: data.revision.content });
        setExpandedGaps(new Set());
        setViewMode("diff");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取版本失败");
    }
  }

  async function saveVersion() {
    setBusy("save");
    setError(null);
    try {
      const res = await fetch(`/api/documents/${docId}/revisions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: noteDraft }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setNoteDraft("");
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

  const lines = useMemo(
    () => (selected ? diffLines(selected.content, content) : []),
    [selected, content],
  );
  const stats = diffStats(lines);
  const changeCount = diffChangeCount(lines);

  /**
   * 词级高亮：把连续的 del/add 行按顺序配对，同一对再比一次词元。
   * 行级结论不变，只是把"改了哪几个词"标出来。
   */
  const wordSegments = useMemo(() => {
    const map = new Map<number, WordSegment[]>();
    let i = 0;
    while (i < lines.length) {
      if (lines[i].kind === "same") {
        i += 1;
        continue;
      }
      const dels: number[] = [];
      const adds: number[] = [];
      while (i < lines.length && lines[i].kind !== "same") {
        if (lines[i].kind === "del") dels.push(i);
        else adds.push(i);
        i += 1;
      }
      const pairs = Math.min(dels.length, adds.length);
      for (let k = 0; k < pairs; k++) {
        const word = diffWords(lines[dels[k]].text, lines[adds[k]].text);
        map.set(dels[k], word.before);
        map.set(adds[k], word.after);
      }
    }
    return map;
  }, [lines]);

  const collapsed = useMemo(() => (selected ? collapseDiff(lines, 3) : []), [selected, lines]);

  function jumpChange(direction: 1 | -1) {
    const container = diffRef.current;
    if (!container) return;
    const nodes = [...container.querySelectorAll<HTMLElement>("[data-change='true']")];
    if (nodes.length === 0) return;
    const top = container.getBoundingClientRect().top;
    const target =
      direction === 1
        ? nodes.find((node) => node.getBoundingClientRect().top > top + 32)
        : [...nodes].reverse().find((node) => node.getBoundingClientRect().top < top - 4);
    (target ?? (direction === 1 ? nodes[0] : nodes[nodes.length - 1])).scrollIntoView({
      block: "center",
      behavior: "smooth",
    });
  }

  function renderDiffLine(
    line: { kind: "same" | "add" | "del"; text: string },
    index: number,
  ) {
    const segments = wordSegments.get(index);
    return (
      <div
        key={`${index}-${line.kind}`}
        data-change={line.kind === "same" ? undefined : "true"}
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
        {segments
          ? segments.map((segment, i) => (
              <span
                key={i}
                className={
                  segment.kind === "add"
                    ? "rounded-sm bg-emerald-500/25"
                    : segment.kind === "del"
                      ? "rounded-sm bg-destructive/25"
                      : undefined
                }
              >
                {segment.text}
              </span>
            ))
          : line.text || " "}
      </div>
    );
  }

  /** 版本类型徽章（按备注识别；自定义备注归为"手动"）。 */
  function revisionKind(note: string): { label: string; className: string } {
    if (note === "自动版本") {
      return { label: "自动", className: "border-foreground/12 bg-muted/60 text-muted-foreground" };
    }
    if (note === "发布") {
      return {
        label: "发布",
        className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
      };
    }
    if (note === "回滚前") {
      return {
        label: "回滚",
        className: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
      };
    }
    if (note === "定稿") {
      return {
        label: "定稿",
        className: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
      };
    }
    if (note === "导入" || note === "剪藏") {
      return {
        label: "导入",
        className: "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300",
      };
    }
    return { label: "手动", className: "border-brand/40 bg-brand/10 text-foreground" };
  }

  /** 按日期分组（今天 / 昨天 / 更早的具体日期）。 */
  const groups = useMemo(() => {
    const out: Array<{ label: string; items: RevisionItem[] }> = [];
    const today = new Date();
    const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const todayStart = dayStart(today);
    const yesterdayStart = todayStart - 24 * 60 * 60 * 1000;
    for (const item of items) {
      const t = dayStart(new Date(item.createdAt));
      const label =
        t === todayStart ? "今天" : t === yesterdayStart ? "昨天" : new Date(item.createdAt).toLocaleDateString("zh-CN");
      const last = out[out.length - 1];
      if (last && last.label === label) last.items.push(item);
      else out.push({ label, items: [item] });
    }
    return out;
  }, [items]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground"
      >
        <History className="size-3" />
        历史
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          hideClose
          aria-label="版本历史"
          // 右侧抽屉形态：Dialog 提供 Esc / 滚动锁 / 焦点陷阱，几何在这里覆盖。
          className="left-auto right-0 top-0 flex h-full w-full max-w-2xl translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-y-0 border-r-0 p-0 print:hidden data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-foreground/[0.07] px-4 py-3">
            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
              <Clock className="size-3.5 text-muted-foreground" />
              版本历史
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {/* 备注内联输入：不再用 window.prompt（原生弹窗与全站观感脱节）。 */}
              <input
                value={noteDraft}
                onChange={(event) => setNoteDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) void saveVersion();
                }}
                maxLength={60}
                placeholder="备注（可留空）"
                className="w-36 rounded-md border border-foreground/12 bg-background/60 px-2 py-1 text-2xs text-foreground outline-none transition focus:border-primary/60"
              />
              <button
                type="button"
                onClick={() => void saveVersion()}
                disabled={busy !== null}
                className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:opacity-50"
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
            <p className="border-b border-destructive/20 bg-destructive/[0.06] px-4 py-2 text-2xs text-destructive">
              {error}
            </p>
          ) : null}

          <div className="grid min-h-0 flex-1 grid-cols-[190px_minmax(0,1fr)]">
            <div className="min-h-0 overflow-y-auto border-r border-foreground/[0.07]">
              {loading ? (
                <p className="px-3 py-4 text-2xs text-muted-foreground">读取中…</p>
              ) : items.length === 0 ? (
                <p className="px-3 py-4 text-2xs leading-relaxed text-muted-foreground">
                  还没有版本。编辑 10 分钟后会自动存一条，发布或回滚时也会自动存，也可以在上面写备注存一版。
                </p>
              ) : (
                groups.map((group) => (
                  <div key={group.label}>
                    <p className="sticky top-0 z-10 bg-card px-3 py-1 text-3xs text-muted-foreground/70">
                      {group.label}
                    </p>
                    <ul className="divide-y divide-foreground/[0.06]">
                      {group.items.map((item, index) => {
                        const kind = revisionKind(item.note);
                        return (
                          <li key={item.id}>
                            <button
                              type="button"
                              onClick={() => void openRevision(item.id)}
                              className={`block w-full px-3 py-2 text-left transition hover:bg-muted/50 ${
                                selected?.id === item.id ? "bg-foreground/[0.06]" : ""
                              }`}
                            >
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`shrink-0 rounded border px-1 py-0.5 text-3xs ${kind.className}`}
                                >
                                  {kind.label}
                                </span>
                                <span className="truncate text-2xs font-medium text-foreground">
                                  {item.note || "版本"}
                                </span>
                                {index === 0 && group === groups[0] ? (
                                  <span className="ml-auto shrink-0 text-3xs text-brand">最新</span>
                                ) : null}
                              </div>
                              <div className="mt-0.5 text-3xs text-muted-foreground">
                                {item.author ? `${item.author} · ` : ""}
                                {formatRelativeTime(item.createdAt)} · {item.chars} 字
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))
              )}
            </div>

            <div className="flex min-h-0 flex-col">
              {selected ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-foreground/[0.07] bg-card px-3 py-2 text-3xs text-muted-foreground">
                    <span>
                      与当前相比：
                      <span className="ml-1 text-emerald-600">+{stats.added}</span>
                      <span className="ml-1 text-destructive">-{stats.removed}</span>
                      <span className="ml-1.5 text-muted-foreground/70">
                        {changeCount} 行改动
                      </span>
                    </span>
                    <div className="flex items-center gap-1">
                      {viewMode === "diff" ? (
                        <>
                          <button
                            type="button"
                            onClick={() => jumpChange(-1)}
                            title="上一处改动"
                            aria-label="上一处改动"
                            className="rounded border border-foreground/12 p-1 transition hover:border-foreground/25"
                          >
                            <ChevronUp className="size-2.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => jumpChange(1)}
                            title="下一处改动"
                            aria-label="下一处改动"
                            className="rounded border border-foreground/12 p-1 transition hover:border-foreground/25"
                          >
                            <ChevronDown className="size-2.5" />
                          </button>
                        </>
                      ) : null}
                      <span className="inline-flex overflow-hidden rounded border border-foreground/12">
                        <button
                          type="button"
                          onClick={() => setViewMode("diff")}
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 transition ${
                            viewMode === "diff"
                              ? "bg-foreground/[0.08] text-foreground"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          <FileDiff className="size-2.5" />
                          差异
                        </button>
                        <button
                          type="button"
                          onClick={() => setViewMode("preview")}
                          className={`inline-flex items-center gap-1 border-l border-foreground/12 px-1.5 py-0.5 transition ${
                            viewMode === "preview"
                              ? "bg-foreground/[0.08] text-foreground"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          <Eye className="size-2.5" />
                          预览
                        </button>
                      </span>
                      <button
                        type="button"
                        onClick={() => setConfirmRestore(true)}
                        disabled={busy !== null}
                        className="inline-flex items-center gap-1 rounded border border-foreground/12 px-1.5 py-0.5 text-3xs font-medium text-foreground transition hover:border-foreground/25 disabled:opacity-50"
                      >
                        {busy === "restore" ? (
                          <Loader2 className="size-2.5 animate-spin" />
                        ) : (
                          <RotateCcw className="size-2.5" />
                        )}
                        回滚到此版本
                      </button>
                    </div>
                  </div>

                  {viewMode === "preview" ? (
                    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                      <Markdown source={selected.content} />
                    </div>
                  ) : (
                    <pre
                      ref={diffRef}
                      className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-2xs leading-relaxed"
                    >
                      {collapsed.map((chunk) => {
                        if (chunk.type === "line") {
                          return renderDiffLine(
                            { kind: chunk.kind, text: chunk.text },
                            chunk.index,
                          );
                        }
                        const gapKey = `${selected.id}:${chunk.from}`;
                        const expanded = expandedGaps.has(gapKey);
                        if (expanded) {
                          return lines
                            .slice(chunk.from, chunk.to)
                            .map((line, offset) => renderDiffLine(line, chunk.from + offset));
                        }
                        return (
                          <div key={`gap-${chunk.from}`} className="py-0.5">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedGaps((set) => new Set(set).add(gapKey))
                              }
                              className="w-full rounded border border-dashed border-foreground/15 py-0.5 text-center text-3xs text-muted-foreground transition hover:border-foreground/30 hover:text-foreground"
                            >
                              展开 {chunk.to - chunk.from} 行未改动
                            </button>
                          </div>
                        );
                      })}
                    </pre>
                  )}
                </>
              ) : (
                <p className="px-3 py-6 text-2xs leading-relaxed text-muted-foreground">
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
        description={
          dirty
            ? "当前有未保存的修改，回滚会覆盖它们（回滚后仍可用 Ctrl/⌘+Z 撤销找回）。当前内容也会先存成一条「回滚前」版本。"
            : "当前内容会先存成一条「回滚前」版本，之后想回来还能再滚。"
        }
        confirmLabel="回滚"
        onConfirm={() => void restore()}
      />
    </>
  );
}
