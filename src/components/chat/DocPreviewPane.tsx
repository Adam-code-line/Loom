"use client";

import { useCallback, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  GripVertical,
  Loader2,
  PencilLine,
  Quote,
} from "lucide-react";

import {
  documentKey,
  fetchDocument,
  invalidateDocCaches,
} from "@/lib/queries/documents";
import { scanBlockSpans } from "@/lib/chat/blocks-parser";
import { Markdown } from "@/lib/chat/markdown";
import { buildDocCiteDraft } from "@/lib/chat/doc-cite";
import type { ChatDocRefMode } from "@/lib/chat/doc-refs";
import { emitDocRefAttach, emitInputInject } from "@/lib/chat/input-inject";
import { useDocumentEditor } from "@/components/docs/useDocumentEditor";

/**
 * 源码模式编辑面按需加载（CodeMirror 只进编辑态的 chunk，不进对话首屏）。
 * 与文档页同一个组件、同一套保存语义（整份 content + 乐观锁）。
 */
const MarkdownSourceEditor = dynamic(
  () =>
    import("@/components/docs/MarkdownSourceEditor").then(
      (mod) => mod.MarkdownSourceEditor,
    ),
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center justify-center py-6">
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
      </div>
    ),
  },
);

/**
 * 右栏内嵌文档预览（「我的文档」与「产出」两个 Tab 共用）。
 *
 * 只管"按 id 取文档 + 分块渲染 + 整份 / 逐块操作"：整篇带入 / 引用检索 /
 * 复制 / 拖拽块进输入框；有写权限时还能切到**源码模式就地编辑**
 * （复用文档页的 `useDocumentEditor`：防抖保存 + 乐观锁 + 冲突处理）。
 * 出现形态（在哪个 Tab、点返回回到哪里）由调用方定。
 */

/** 预览正文最多渲染多少块：侧栏是速查不是全文阅读，超出的提示去文档页看。 */
const PREVIEW_SPAN_LIMIT = 60;

/** 复制成功提示的停留时长。 */
const COPIED_RESET_MS = 1500;

export function DocPreviewPane({
  docId,
  onBack,
  backTitle = "返回文档列表",
  metaLabel = null,
}: {
  docId: string;
  onBack: () => void;
  backTitle?: string;
  /** 标题旁的来源 / 类型小徽标（产出 Tab 用来标文档类型，如「分析」「简报」）。 */
  metaLabel?: string | null;
}) {
  const docQuery = useQuery({
    queryKey: documentKey(docId),
    queryFn: ({ signal }) => fetchDocument(docId, signal),
  });
  const doc = docQuery.data ?? null;

  const spans = useMemo(
    () => (doc ? scanBlockSpans(doc.content) : []),
    [doc],
  );
  const truncated = spans.length > PREVIEW_SPAN_LIMIT;
  const visibleSpans = truncated ? spans.slice(0, PREVIEW_SPAN_LIMIT) : spans;

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const queryClient = useQueryClient();

  /** 复制 + 短暂的"已复制"反馈。失败静默（剪贴板被拒是浏览器策略问题，不打断）。 */
  const copyText = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, COPIED_RESET_MS);
    } catch {
      // 不打断：用户仍可以选中正文手动复制。
    }
  }, []);

  /** 引用进输入框（等用户确认，不发送）。 */
  const cite = useCallback((title: string, blockText?: string) => {
    emitInputInject(buildDocCiteDraft(title, blockText));
  }, []);

  /** 把整份文档挂到输入栏待发送区（整篇带入 / 引用检索），不自动发送。 */
  const attachDoc = useCallback(
    (id: string, title: string, mode: ChatDocRefMode) => {
      emitDocRefAttach({ id, title, mode });
    },
    [],
  );

  if (docQuery.isPending || (!doc && !docQuery.error)) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        加载中…
      </div>
    );
  }

  if (docQuery.error || !doc) {
    return (
      <div className="min-h-0 flex-1 px-3 py-3">
        <p className="rounded-lg border border-destructive/30 bg-destructive/[0.04] px-2 py-1.5 text-2xs text-destructive">
          {docQuery.error?.message ?? "文档加载失败"}
        </p>
        <button
          type="button"
          onClick={onBack}
          className="mt-2 text-xs text-muted-foreground transition hover:text-foreground"
        >
          返回列表
        </button>
      </div>
    );
  }

  // 写权限（owner / edit 档）才给源码编辑入口；写权限本身由 PATCH 的归属闸把关。
  const canEditDoc = doc.role === "owner" || doc.role === "edit";

  if (editing && canEditDoc) {
    return (
      <DocSourceEditPane
        docId={doc.id}
        title={doc.title}
        initialContent={doc.content}
        initialUpdatedAt={doc.updatedAt}
        onDone={() => {
          setEditing(false);
          // 正文改过：列表摘要 / 产出 / 文档缓存统一失效（与文档页保存同口径）。
          invalidateDocCaches(queryClient);
        }}
      />
    );
  }

  return (
    <>
      {/* 预览头：返回 + 标题 + 类型徽标 + 去文档页 + 整份操作（不画重线，靠留白与列表区分） */}
      <div className="shrink-0 px-3 pb-2 pt-1">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onBack}
            title={backTitle}
            className="rounded-md p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
          >
            <span className="sr-only">{backTitle}</span>
            <ArrowLeft className="size-3.5" />
          </button>
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground" title={doc.title}>
            {doc.title}
          </span>
          {metaLabel ? (
            <span className="shrink-0 rounded-full bg-foreground/[0.05] px-1.5 py-0.5 text-3xs text-muted-foreground">
              {metaLabel}
            </span>
          ) : null}
          <Link
            href={`/docs/${doc.id}`}
            title="在文档页打开（可编辑）"
            className="rounded-md p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
          >
            <span className="sr-only">在文档页打开</span>
            <ExternalLink className="size-3.5" />
          </Link>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 px-1">
          <button
            type="button"
            onClick={() => attachDoc(doc.id, doc.title, "full")}
            title="整篇带入上下文（全文随下一条消息发送）"
            className="inline-flex items-center gap-1 rounded-lg border border-foreground/[0.1] px-2 py-1 text-2xs text-muted-foreground transition hover:border-primary/40 hover:text-foreground"
          >
            <BookOpen className="size-3" />
            整篇带入
          </button>
          <button
            type="button"
            onClick={() => attachDoc(doc.id, doc.title, "reference")}
            title="引用给 AI 检索（只给文档信息，由 AI 决定是否读取全文）"
            className="inline-flex items-center gap-1 rounded-lg border border-foreground/[0.1] px-2 py-1 text-2xs text-muted-foreground transition hover:border-primary/40 hover:text-foreground"
          >
            <Quote className="size-3" />
            引用检索
          </button>
          <button
            type="button"
            onClick={() => void copyText(`doc:${doc.id}`, doc.content)}
            className="inline-flex items-center gap-1 rounded-lg border border-foreground/[0.1] px-2 py-1 text-2xs text-muted-foreground transition hover:border-primary/40 hover:text-foreground"
          >
            {copiedKey === `doc:${doc.id}` ? (
              <>
                <Check className="size-3 text-brand" />
                已复制
              </>
            ) : (
              <>
                <Copy className="size-3" />
                复制全文
              </>
            )}
          </button>
          {canEditDoc ? (
            <button
              type="button"
              onClick={() => setEditing(true)}
              title="在右栏直接改正文（源码模式，自动保存）"
              className="inline-flex items-center gap-1 rounded-lg border border-foreground/[0.1] px-2 py-1 text-2xs text-muted-foreground transition hover:border-primary/40 hover:text-foreground"
            >
              <PencilLine className="size-3" />
              编辑正文
            </button>
          ) : null}
        </div>
      </div>

      {/* 正文：按块渲染，块可拖拽进输入框，悬停出现 复制/引用。 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
        {visibleSpans.length === 0 ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">
            这份文档还没有正文。
          </p>
        ) : null}
        {visibleSpans.map((span) => {
          const raw = span.raw.trim();
          const key = `${span.kind}:${span.start}`;
          return (
            <div
              key={key}
              className="group/block relative rounded-lg px-1 py-1 transition-colors hover:bg-foreground/[0.03]"
            >
              {/* 拖拽把手：拖进输入框即插入这段原文（markdown 保真）。
                  把手单独可拖而不是整块 draggable——否则正文文字没法选中复制。 */}
              <span
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("text/plain", raw);
                  e.dataTransfer.effectAllowed = "copy";
                }}
                title="拖到输入框插入这段内容"
                className="absolute -left-1.5 top-2 hidden cursor-grab rounded border border-foreground/[0.08] bg-card p-0.5 text-muted-foreground shadow-panel group-hover/block:block active:cursor-grabbing"
              >
                <GripVertical className="size-3" />
                <span className="sr-only">拖拽这段内容到输入框</span>
              </span>

              {/* 悬停操作条：复制 / 引用（草稿进输入框）。 */}
              <span className="absolute right-1 top-1 z-10 hidden items-center gap-0.5 rounded-md border border-foreground/[0.08] bg-card p-0.5 shadow-panel group-hover/block:flex">
                <button
                  type="button"
                  onClick={() => void copyText(key, raw)}
                  title="复制这段"
                  className="rounded p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
                >
                  <span className="sr-only">复制这段</span>
                  {copiedKey === key ? (
                    <Check className="size-3 text-brand" />
                  ) : (
                    <Copy className="size-3" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => cite(doc.title, raw)}
                  title="引用这段提问（填进输入框）"
                  className="rounded p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
                >
                  <span className="sr-only">引用这段提问</span>
                  <Quote className="size-3" />
                </button>
              </span>

              <Markdown source={raw} />
            </div>
          );
        })}
        {truncated ? (
          <p className="px-2 py-2 text-2xs text-muted-foreground">
            正文较长，只预览前 {PREVIEW_SPAN_LIMIT} 块——
            <Link
              href={`/docs/${doc.id}`}
              className="text-primary underline-offset-2 hover:underline"
            >
              去文档页查看全文
            </Link>
          </p>
        ) : null}
      </div>
    </>
  );
}

/** 保存状态的短文案（无冲突时显示在工具条左侧）。 */
function saveStatusLabel(status: ReturnType<typeof useDocumentEditor>["status"]): string {
  switch (status) {
    case "saving":
      return "保存中…";
    case "saved":
      return "已保存";
    case "error":
      return "保存失败";
    case "conflict":
      return "这份文档在别处改过了";
    default:
      return "改动会自动保存";
  }
}

/**
 * 右栏源码模式编辑：整份 markdown 直接改，保存走文档页同一条写路径
 * （`useDocumentEditor`：防抖保存 + baseUpdatedAt 乐观锁 + 冲突三选）。
 *
 * 只承载"改正文"这一件事——标签 / 类型 / 目录等整理字段仍在文档页。
 */
function DocSourceEditPane({
  docId,
  title,
  initialContent,
  initialUpdatedAt,
  onDone,
}: {
  docId: string;
  title: string;
  initialContent: string;
  initialUpdatedAt: number;
  onDone: () => void;
}) {
  const editor = useDocumentEditor({ docId, initialContent, initialUpdatedAt });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-3 pb-1 pt-1">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              // 先把 400ms 防抖窗口里的改动冲掉，再退出编辑态，避免最后一次输入丢失。
              editor.flush();
              onDone();
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-foreground px-2 py-1 text-2xs font-medium text-background transition hover:opacity-90"
          >
            <Check className="size-3" />
            完成
          </button>
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground" title={title}>
            {title}
          </span>
          <span
            className={`shrink-0 text-3xs ${
              editor.status === "error" || editor.status === "conflict"
                ? "text-destructive"
                : "text-muted-foreground"
            }`}
            title={editor.error ?? undefined}
          >
            {saveStatusLabel(editor.status)}
          </span>
        </div>
        {editor.status === "conflict" ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded-lg border border-warning/40 bg-warning/[0.06] px-2 py-1.5">
            <span className="text-3xs text-warning">另一处已改过这份文档：</span>
            <button
              type="button"
              onClick={editor.takeServer}
              className="rounded border border-foreground/12 px-1.5 py-0.5 text-3xs text-foreground transition hover:border-foreground/30"
            >
              以服务端为准
            </button>
            <button
              type="button"
              onClick={editor.overwrite}
              className="rounded border border-warning/50 px-1.5 py-0.5 text-3xs text-warning transition hover:bg-warning/10"
            >
              用我的版本覆盖
            </button>
          </div>
        ) : null}
      </div>
      {/* 编辑面撑满面板剩余高度（与预览态正文同高），滚动交给编辑器自己。 */}
      <div className="min-h-0 flex-1 px-2 pb-2">
        <MarkdownSourceEditor
          value={editor.content}
          onChange={editor.update}
          ariaLabel={`编辑正文：${title}`}
          fill
        />
      </div>
    </div>
  );
}
