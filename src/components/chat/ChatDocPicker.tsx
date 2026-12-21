"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, FileText, Inbox, Loader2, Quote, Search } from "lucide-react";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  DOC_REF_MODE_LABELS,
  type ChatDocRefMode,
} from "@/lib/chat/doc-refs";
import type { DocSummary } from "@/lib/documents/types";
import { documentsKey, fetchDocuments } from "@/lib/queries/documents";

/**
 * 输入栏「+ → 引用文档」选择器：搜索用户可见文档，每篇提供两个动作——
 * 「整篇带入」（全文作为上下文）与「引用」（只给 id/标题/摘要，AI 按需 read_doc）。
 *
 * 复用「我的文档」同一个查询 key 与读模型，不另写一份列表口径。
 */
export function ChatDocPicker({
  open,
  onOpenChange,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (ref: { id: string; title: string; mode: ChatDocRefMode }) => void;
}) {
  const [rawQuery, setRawQuery] = useState("");
  const [keyword, setKeyword] = useState("");

  useEffect(() => {
    if (!open) {
      setRawQuery("");
      setKeyword("");
    }
  }, [open]);

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(rawQuery.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [rawQuery]);

  const docsQuery = useQuery({
    queryKey: documentsKey(keyword, "all"),
    queryFn: ({ signal }) => fetchDocuments(keyword, signal, "all"),
    enabled: open,
    staleTime: 0,
  });
  const docs = docsQuery.data ?? [];

  function pick(doc: DocSummary, mode: ChatDocRefMode) {
    onPick({ id: doc.id, title: doc.title, mode });
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl p-0">
        <div className="border-b border-foreground/[0.07] px-5 py-4 pr-10">
          <DialogTitle>引用文档</DialogTitle>
          <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            「整篇带入」把文档全文作为本轮上下文；「引用」只提供文档信息，由 AI
            按需调用 read_doc 读取全文（当前模型不支持工具时自动降级为整篇带入）。
          </p>
        </div>

        <div className="px-5 pt-3">
          <div className="flex items-center gap-2 rounded-lg border border-foreground/12 bg-background/60 px-2.5 focus-within:border-primary/50">
            <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <input
              autoFocus
              value={rawQuery}
              onChange={(event) => setRawQuery(event.target.value)}
              placeholder="搜索文档标题或正文…"
              aria-label="搜索文档"
              className="min-w-0 flex-1 bg-transparent py-2 text-xs text-foreground outline-none placeholder:text-muted-foreground"
            />
            {docsQuery.isFetching ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />
            ) : null}
          </div>
        </div>

        <div className="max-h-80 overflow-y-auto px-2 pb-2 pt-2">
          {docsQuery.isPending ? (
            <p className="flex items-center gap-2 px-3 py-4 text-2xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              正在加载文档…
            </p>
          ) : docsQuery.isError ? (
            <p className="px-3 py-4 text-2xs text-destructive">文档列表加载失败，请稍后重试。</p>
          ) : docs.length === 0 ? (
            <p className="px-3 py-4 text-2xs text-muted-foreground">
              {keyword ? "没有找到匹配的文档。" : "还没有可引用的文档。"}
            </p>
          ) : (
            <ul className="space-y-0.5">
              {docs.map((doc) => (
                <li
                  key={doc.id}
                  className="flex items-center gap-2 rounded-lg px-2 py-2 transition-colors hover:bg-foreground/[0.04]"
                >
                  {doc.inbox ? (
                    <Inbox className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  ) : (
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-foreground">
                        {doc.title || "未命名文档"}
                      </span>
                      {doc.inbox ? (
                        <span className="shrink-0 rounded-full bg-warning/12 px-1.5 py-0.5 text-3xs text-warning">
                          草稿
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 line-clamp-1 text-2xs text-muted-foreground">
                      {doc.excerpt || "（还没有正文）"}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      title={DOC_REF_MODE_LABELS.full}
                      aria-label={`整篇带入《${doc.title || "未命名文档"}》`}
                      onClick={() => pick(doc, "full")}
                      className="inline-flex items-center gap-1 rounded-md border border-foreground/12 px-1.5 py-1 text-2xs text-muted-foreground transition hover:border-primary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <BookOpen className="size-3" aria-hidden />
                      整篇
                    </button>
                    <button
                      type="button"
                      title={DOC_REF_MODE_LABELS.reference}
                      aria-label={`引用检索《${doc.title || "未命名文档"}》`}
                      onClick={() => pick(doc, "reference")}
                      className="inline-flex items-center gap-1 rounded-md border border-foreground/12 px-1.5 py-1 text-2xs text-muted-foreground transition hover:border-primary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Quote className="size-3" aria-hidden />
                      引用
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
