"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, FileText, Inbox, Loader2 } from "lucide-react";

import type { DocSummary } from "@/lib/documents/types";
import { docKindLabel } from "@/lib/documents/taxonomy";
import { formatRelativeTime } from "@/lib/format";
import {
  conversationOutputsKey,
  fetchConversationOutputs,
} from "@/lib/queries/documents";
import { cn } from "@/lib/utils";
import { DocPreviewPane } from "./DocPreviewPane";

/**
 * 对话右栏「产出」Tab：当前对话产出的文档（对话沉淀 + 任务交付物，含草稿）。
 *
 * 数据复用 `conversationOutputsKey` / `fetchConversationOutputs`（与文档界面同源），
 * 归属由 `Document.sourceConversationId` 收口；列表点开在本栏内嵌预览，不整页跳转。
 * 「新产出自动打开」是本地偏好（默认开），由 ChatWorkspace 持有并落 localStorage。
 */
export function ChatOutputsPanel({
  conversationId,
  selectedId,
  onSelect,
  autoOpen,
  onAutoOpenChange,
  newOutputIds = [],
}: {
  conversationId: string | null;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  autoOpen: boolean;
  onAutoOpenChange: (enabled: boolean) => void;
  /** 新产生、尚未点开的产出 id：列表行显示「新」点。 */
  newOutputIds?: readonly string[];
}) {
  const outputQuery = useQuery({
    queryKey: conversationOutputsKey(conversationId ?? ""),
    queryFn: ({ signal }) => fetchConversationOutputs(conversationId ?? "", signal),
    enabled: Boolean(conversationId),
    staleTime: 0,
    refetchOnMount: "always",
  });
  const outputs = outputQuery.data ?? [];

  if (selectedId) {
    const selected = outputs.find((item) => item.id === selectedId) ?? null;
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <DocPreviewPane
          docId={selectedId}
          onBack={() => onSelect(null)}
          backTitle="返回产出列表"
          metaLabel={selected ? outputMetaLabel(selected) : null}
        />
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
      <div className="flex items-center justify-between gap-2 px-1.5 pt-1">
        <p className="min-w-0 truncate text-2xs text-muted-foreground">
          本对话产出的文档（含任务报告）
        </p>
        <button
          type="button"
          role="switch"
          aria-checked={autoOpen}
          aria-label="新产出自动在右栏打开"
          title="任务完成或对话产生新文档时，自动在右栏打开预览"
          onClick={() => onAutoOpenChange(!autoOpen)}
          className="inline-flex shrink-0 items-center gap-1.5 text-3xs text-muted-foreground transition hover:text-foreground"
        >
          <span>自动打开</span>
          <span
            className={cn(
              "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors",
              autoOpen ? "border-brand/50 bg-brand/80" : "border-foreground/15 bg-muted",
            )}
          >
            <span
              className={cn(
                "absolute top-0.5 size-3 rounded-full bg-background shadow-sm transition-[left]",
                autoOpen ? "left-[14px]" : "left-0.5",
              )}
            />
          </span>
        </button>
      </div>

      {!conversationId ? (
        <p className="px-1.5 py-3 text-2xs text-muted-foreground">
          发送消息并沉淀为文档后，本对话的产出会出现在这里。
        </p>
      ) : outputQuery.isPending ? (
        <p className="flex items-center gap-2 px-1.5 py-3 text-2xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          加载中…
        </p>
      ) : outputQuery.error ? (
        <p className="mx-1.5 mt-1.5 rounded-lg border border-destructive/30 bg-destructive/[0.04] px-2 py-1.5 text-2xs text-destructive">
          {outputQuery.error.message}
        </p>
      ) : outputs.length === 0 ? (
        <p className="px-1.5 py-3 text-2xs text-muted-foreground">
          本对话还没有产出文档。可在回答下方点「存为文档」，或在对话里派发整理 / 体检任务。
        </p>
      ) : (
        <ul className="mt-1 space-y-0.5">
          {outputs.map((doc) => (
            <OutputRow
              key={doc.id}
              doc={doc}
              isNew={newOutputIds.includes(doc.id)}
              onOpen={() => onSelect(doc.id)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** 产出条目类型徽标：空类型 / 未知类型不显示（降级集中由 docKindLabel 处理）。 */
function outputMetaLabel(doc: DocSummary): string | null {
  if (!doc.docKind) return null;
  const label = docKindLabel(doc.docKind);
  return label && label !== "未分类" ? label : null;
}

function OutputRow({
  doc,
  isNew,
  onOpen,
}: {
  doc: DocSummary;
  isNew: boolean;
  onOpen: () => void;
}) {
  const kindLabel = outputMetaLabel(doc);
  return (
    <li className="group relative flex items-start gap-2 rounded-lg px-1.5 py-2 transition-colors hover:bg-foreground/[0.04]">
      <button
        type="button"
        onClick={onOpen}
        title="在右栏预览这份产出"
        className="flex min-w-0 flex-1 items-start gap-2 text-left"
      >
        {doc.inbox ? (
          <Inbox className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            {isNew ? (
              <span
                className="size-1.5 shrink-0 rounded-full bg-brand"
                aria-label="新产出"
                title="本次对话新产生"
              />
            ) : null}
            <span className="truncate text-xs font-medium text-foreground">{doc.title}</span>
            {kindLabel ? (
              <span className="shrink-0 rounded-full bg-foreground/[0.05] px-1.5 py-0.5 text-3xs text-muted-foreground">
                {kindLabel}
              </span>
            ) : null}
            {doc.inbox ? (
              <span className="shrink-0 rounded bg-warning/10 px-1 text-3xs text-warning">
                草稿
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted-foreground">
            <span className="shrink-0">{formatRelativeTime(doc.updatedAt)}</span>
            {doc.excerpt ? <span className="truncate">{doc.excerpt}</span> : null}
          </span>
        </span>
      </button>
      <Link
        href={`/docs/${doc.id}`}
        title="在文档页打开（可编辑）"
        className="mt-0.5 shrink-0 rounded-md p-1 text-muted-foreground opacity-0 transition hover:bg-muted/60 hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
      >
        <span className="sr-only">在文档页打开</span>
        <ExternalLink className="size-3" />
      </Link>
    </li>
  );
}
