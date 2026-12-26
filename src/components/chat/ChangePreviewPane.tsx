"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ExternalLink, Loader2 } from "lucide-react";

import { DocDiffView, diffBadgeText } from "@/components/docs/DocDiffView";
import { appliedDiffHasBody, appliedDiffRenamed } from "@/lib/agent/change-diff";
import type { ConversationChangeView } from "@/lib/agent/conversation-changes.server";
import { Markdown } from "@/lib/chat/markdown";
import { documentKey, fetchDocument } from "@/lib/queries/documents";
import { cn } from "@/lib/utils";

/**
 * 右栏「产出 → 本次改动」的预览面：AI 签收时对文档做的改动（diff 快照）。
 *
 * 与「待签收提案」的区别：这里已经是落库后的既成事实，不可再编辑，
 * 所以只提供「改动 / 全文」两种读法 + 打开文档页；diff 是签收时刻的快照，
 * 文档后续被继续编辑也不会改变它（AGENTS §「产出改动」口径）。
 */
export function ChangePreviewPane({
  change,
  onBack,
}: {
  change: ConversationChangeView;
  onBack: () => void;
}) {
  const hasDiff = appliedDiffHasBody(change.diff);
  const renamed = appliedDiffRenamed(change.diff);
  const [mode, setMode] = useState<"diff" | "doc">(hasDiff ? "diff" : "doc");

  const docQuery = useQuery({
    queryKey: documentKey(change.docId),
    queryFn: ({ signal }) => fetchDocument(change.docId, signal),
    enabled: mode === "doc",
    staleTime: 0,
  });

  const badge = diffBadgeText(change.diff);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 头部：返回 + 文档标题 + 类型 / 任务 / 时间（与文档预览同高同节奏） */}
      <div className="shrink-0 px-3 pb-2 pt-1">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onBack}
            title="返回产出列表"
            className="rounded-md p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
          >
            <span className="sr-only">返回产出列表</span>
            <ArrowLeft className="size-3.5" />
          </button>
          <span
            className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
            title={change.docTitle}
          >
            {change.docTitle}
          </span>
          <Link
            href={`/docs/${change.docId}`}
            title="在文档页打开（可编辑）"
            className="shrink-0 rounded-md p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
          >
            <span className="sr-only">在文档页打开</span>
            <ExternalLink className="size-3.5" />
          </Link>
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 px-1 text-3xs text-muted-foreground">
          <span className="rounded-full bg-foreground/[0.05] px-1.5 py-0.5">{change.kindLabel}</span>
          {badge ? <span className="tabular-nums">{badge}</span> : null}
          {change.count > 1 ? <span>改过 {change.count} 次</span> : null}
          <span className="truncate">{change.taskLabel}</span>
          <span className="text-muted-foreground/60">·</span>
          <span>{change.timeLabel}</span>
        </p>
      </div>

      {/* 视图切换：有正文改动才给「改动」，否则只能读全文 */}
      {hasDiff ? (
        <div className="shrink-0 px-3 pb-1.5">
          <div className="inline-flex items-center rounded-lg bg-foreground/[0.04] p-0.5">
            {(
              [
                { value: "diff", label: "改动" },
                { value: "doc", label: "全文" },
              ] as const
            ).map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => setMode(item.value)}
                aria-pressed={mode === item.value}
                className={cn(
                  "rounded-md px-2 py-0.5 text-2xs transition",
                  mode === item.value
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {mode === "diff" && hasDiff ? (
          <div>
            {renamed && change.diff ? (
              <p className="px-1 pb-1 text-2xs text-muted-foreground">
                标题：{change.diff.titleFrom || "（空）"} → <span className="text-foreground">{change.diff.titleTo}</span>
              </p>
            ) : null}
            <DocDiffView lines={change.diff?.lines ?? []} />
            {change.diff?.truncated ? (
              <p className="mt-1 px-1 text-2xs text-muted-foreground/70">
                变更过大，仅展示前段；完整内容请打开文档。
              </p>
            ) : null}
          </div>
        ) : docQuery.isPending ? (
          <p className="flex items-center gap-2 px-1 py-3 text-2xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            加载文档…
          </p>
        ) : docQuery.error ? (
          <p className="rounded-lg border border-destructive/30 bg-destructive/[0.04] px-2 py-1.5 text-2xs text-destructive">
            {docQuery.error.message}
          </p>
        ) : (
          <Markdown source={docQuery.data?.content ?? ""} />
        )}

        {change.summary ? (
          <p className="mt-2 px-1 text-2xs leading-relaxed text-muted-foreground/80">
            {change.summary}
          </p>
        ) : null}
        <p className="mt-1 px-1 text-3xs text-muted-foreground/70">
          这是签收时的改动快照；文档之后继续编辑，不会改变这里。
        </p>
      </div>
    </div>
  );
}
