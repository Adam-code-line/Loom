"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, GitMerge } from "lucide-react";

import { mergeConflictBlocks, summarizeConflict } from "@/lib/documents/conflict-merge";

/**
 * 保存冲突与多标签页预警（P0 §5.3 + C4 冲突降级）。
 *
 * 两个提示互斥：预警在冲突发生**之前**说"有别人在改"，冲突条则是已经
 * 409 了，必须让用户裁决后才能继续保存。
 *
 * C4 在二选一之上加了块级合并：按块切分对比两份内容，用户可以只把有
 * 差异的某几块换成服务端版本，其余保留自己的——比"整份覆盖"少丢东西。
 * 块数不一致（有人增删了围栏块）时不给逐块操作，只展示统计与整份取舍：
 * 结构已经分叉，硬拼会拼出语义错误的内容。
 */
export function DocConflictBanner({
  peerNote,
  conflict,
  localContent,
  serverContent,
  onTakeServer,
  onOverwrite,
  onMerge,
}: {
  /** 另一个标签页刚保存过（静默 6 秒后由 DocEditor 撤下）。 */
  peerNote: boolean;
  /** 当前保存已被服务端拒绝（409）。 */
  conflict: boolean;
  /** 本地未保存的内容（块级对比的一侧）。 */
  localContent: string;
  /** 409 时服务端返回的那一份；没有冲突时为空串。 */
  serverContent: string;
  onTakeServer: () => void;
  onOverwrite: () => void;
  /** 逐块采纳后的合并内容，交给编辑器以服务端版本为 base 覆盖保存。 */
  onMerge: (next: string) => void;
}) {
  const summary = useMemo(
    () => (conflict ? summarizeConflict(localContent, serverContent) : null),
    [conflict, localContent, serverContent],
  );
  const [adopt, setAdopt] = useState<Set<number>>(new Set());
  const [showDiff, setShowDiff] = useState(false);

  // 换了一份冲突版本就重置选择：旧勾选的块号在新差异里没有意义。
  useEffect(() => {
    setAdopt(new Set());
    setShowDiff(false);
  }, [serverContent]);

  const toggle = (index: number) => {
    setAdopt((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const merged = () => {
    if (!summary?.comparable || adopt.size === 0) return;
    const next = mergeConflictBlocks(localContent, serverContent, [...adopt]);
    if (next !== null) onMerge(next);
  };

  return (
    <>
      {peerNote && !conflict ? (
        <div className="mt-3 rounded-lg border border-brand/30 bg-brand/[0.06] px-3 py-2 text-xs text-foreground">
          另一个标签页刚保存过这篇文档。继续编辑的话，保存时会先让你选择「以服务端为准」或「用我的覆盖」。
        </div>
      ) : null}

      {conflict ? (
        <div className="mt-3 rounded-xl border border-destructive/30 bg-destructive/[0.06] px-3 py-2.5 text-xs leading-relaxed text-foreground">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1 font-medium">
              <AlertTriangle className="size-3.5 text-destructive" />
              这份文档在别处改过了
            </span>
            {summary ? (
              <span className="text-muted-foreground">
                服务端 {summary.serverChars} 字 / 本地 {summary.localChars} 字 ·{" "}
                {summary.comparable
                  ? `${summary.changed.length} 个块不同`
                  : `块数不同（${summary.localBlocks} vs ${summary.serverBlocks}），只能整份取舍`}
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-muted-foreground">
            你的改动还在，但直接保存会覆盖掉另一处的版本。先选一个：
          </p>

          <span className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onTakeServer}
              className="rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-foreground shadow-panel transition hover:border-foreground/25"
            >
              以服务端为准
            </button>
            <button
              type="button"
              onClick={onOverwrite}
              className="rounded-md border border-destructive/30 px-2 py-1 text-2xs font-medium text-destructive transition hover:bg-destructive/10"
            >
              用我的覆盖
            </button>
            {summary?.comparable && summary.changed.length > 0 ? (
              <>
                <button
                  type="button"
                  onClick={() => setShowDiff((value) => !value)}
                  aria-expanded={showDiff}
                  className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-foreground shadow-panel transition hover:border-foreground/25"
                >
                  {showDiff ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
                  逐块对比（{summary.changed.length}）
                </button>
                <button
                  type="button"
                  onClick={merged}
                  disabled={adopt.size === 0}
                  className="inline-flex items-center gap-1 rounded-md border border-brand/50 bg-brand/10 px-2 py-1 text-2xs font-medium text-foreground transition hover:border-brand disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <GitMerge className="size-3" />
                  采用所选块并保存
                  {adopt.size > 0 ? `（${adopt.size}）` : ""}
                </button>
              </>
            ) : null}
          </span>

          {showDiff && summary?.comparable ? (
            <ul className="mt-2 max-h-72 space-y-2 overflow-y-auto pr-1">
              {summary.changed.map((diff) => (
                <li key={diff.index} className="rounded-lg border border-foreground/10 bg-card/70 p-2">
                  <label className="flex cursor-pointer items-start gap-2">
                    <input
                      type="checkbox"
                      checked={adopt.has(diff.index)}
                      onChange={() => toggle(diff.index)}
                      className="mt-0.5 size-3.5 accent-[hsl(var(--brand))]"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-3xs text-muted-foreground">
                        <span className="font-medium text-foreground">第 {diff.index + 1} 块</span>
                        <span>{diff.kind}</span>
                        <span>
                          {diff.localChars} → {diff.serverChars} 字
                        </span>
                        <span className="text-brand/80">勾选 = 用服务端这一块</span>
                      </span>
                      <span className="mt-1 grid gap-1 sm:grid-cols-2">
                        <span className="rounded border border-foreground/10 bg-muted/30 px-1.5 py-1 text-3xs leading-snug">
                          <span className="mb-0.5 block text-muted-foreground/70">我的</span>
                          <span className="line-clamp-3 break-words">{diff.local || "（空块）"}</span>
                        </span>
                        <span className="rounded border border-brand/25 bg-brand/[0.04] px-1.5 py-1 text-3xs leading-snug">
                          <span className="mb-0.5 block text-muted-foreground/70">服务端</span>
                          <span className="line-clamp-3 break-words">{diff.server || "（空块）"}</span>
                        </span>
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
