"use client";

import type { DiffLine } from "@/lib/documents/diff";
import { cn } from "@/lib/utils";

/**
 * 行级 diff 展示（只读）：任务台提案审阅、右栏待签收预览、右栏改动预览共用一份。
 *
 * 只负责"把 diff 画出来"：截断提示与标题改名由调用方按各自语境展示，
 * 避免同一个组件在不同面板里写出两套口径。
 */
export function DocDiffView({
  lines,
  className,
}: {
  lines: readonly DiffLine[];
  /** 高度 / 外边距由调用方决定（任务台是 max-h-80，右栏是撑满剩余空间）。 */
  className?: string;
}) {
  if (lines.length === 0) return null;
  return (
    <div
      className={cn(
        "overflow-auto rounded-lg border border-foreground/10 bg-muted/30 px-2 py-1.5 font-mono text-3xs leading-relaxed",
        className,
      )}
    >
      {lines.map((line, index) => (
        <div
          key={index}
          className={
            line.kind === "add"
              ? "whitespace-pre-wrap break-all text-emerald-600"
              : line.kind === "del"
                ? "whitespace-pre-wrap break-all text-destructive"
                : "whitespace-pre-wrap break-all text-muted-foreground"
          }
        >
          {(line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  ") + line.text}
        </div>
      ))}
    </div>
  );
}

/** 改动规模徽章文案（`+12 / −3`）；没有正文增减时返回 null。 */
export function diffBadgeText(diff: { added: number; removed: number } | null): string | null {
  if (!diff || (diff.added === 0 && diff.removed === 0)) return null;
  return `+${diff.added} / −${diff.removed}`;
}
