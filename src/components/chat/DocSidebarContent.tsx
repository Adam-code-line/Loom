"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  Check,
  Copy,
  FileText,
  Inbox,
  Loader2,
  PanelRightClose,
  Quote,
  Search,
  X,
} from "lucide-react";

import { formatRelativeTime } from "@/lib/format";
import { documentsKey, fetchDocuments } from "@/lib/queries/documents";
import type { ChatDocRefMode } from "@/lib/chat/doc-refs";
import { emitDocRefAttach } from "@/lib/chat/input-inject";
import type { ConversationSource } from "@/lib/chat/conversation-sources";
import type { DocSummary } from "@/lib/documents/types";
import { ChatContextPanel } from "./ChatContextPanel";
import { ChatImageGalleryPanel } from "./ChatImageGalleryPanel";
import { ChatOutputsPanel } from "./ChatOutputsPanel";
import { DocPreviewPane } from "./DocPreviewPane";
import {
  DOC_SIDEBAR_TABS,
  type DocSidebarViewProps,
} from "./doc-sidebar-tabs";

/**
 * 文档侧栏内容：三个 Tab——「我的文档」（全量目录 + 内嵌预览）、
 * 「产出」（当前对话产出 + 内嵌预览）、「上下文」（后台任务 / 来源）。
 *
 * 与 SidebarContent 同一条分工：这里只管"取数 + 渲染"，出现形态
 * （桌面常驻右栏 / 窄屏抽屉）由 ChatDocSidebar 决定。
 *
 * Tab / 产出选中态由 ChatWorkspace 受控（悬浮 tab 与自动弹出都要能
 * 切 Tab 并定位到某篇产出），这里不自持。文档列表 staleTime 为 0：
 * 从文档页改完再回来自动刷新，与文档界面同步。
 *
 * 「引用」不直接发送：把预设草稿塞进输入框等用户确认——与块的追问
 * （draft 通道）同一产品语义，发送权在用户手里。
 */

/** 复制成功提示的停留时长。 */
const COPIED_RESET_MS = 1500;

export function DocSidebarContent({
  conversationId = null,
  sources = [],
  onClose,
  onCollapse,
  view,
}: {
  /** 当前会话 id（产出 / 上下文的取数按它）。 */
  conversationId?: string | null;
  /** 当前对话来源（图片 / 文件 / 链接，来自实时消息）。 */
  sources?: ConversationSource[];
  /** 显示关闭按钮时（仅窄屏抽屉）的回调。 */
  onClose?: () => void;
  /** 桌面端头部「收起」按钮的回调；不传则不显示（窄屏抽屉用 onClose）。 */
  onCollapse?: () => void;
  /** 受控的右栏视图状态（Tab / 产出选中 / 自动打开偏好 / 新产出红点）。 */
  view: DocSidebarViewProps;
}) {
  const { tab, onTabChange } = view;
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [queryInput, setQueryInput] = useState("");
  // 防抖后的关键词：输入不抖着打接口，300ms 与主流搜索框一致。
  const [keyword, setKeyword] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(queryInput), 300);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  // 切走「我的文档」时收起搜索框，回来保持干净。
  useEffect(() => {
    if (tab !== "docs") {
      setSearchOpen(false);
      setQueryInput("");
    }
  }, [tab]);

  const listQuery = useQuery({
    // 侧栏是「含草稿」的消费方（M6）：显式 inbox=all，逐行用收件箱图标标草稿。
    queryKey: documentsKey(keyword, "all"),
    queryFn: ({ signal }) => fetchDocuments(keyword, signal, "all"),
    staleTime: 0,
    refetchOnMount: "always",
  });
  const docs = listQuery.data ?? [];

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

  /** 把整份文档挂到输入栏待发送区（整篇带入 / 引用检索），不自动发送。 */
  const attachDoc = useCallback(
    (id: string, title: string, mode: ChatDocRefMode) => {
      emitDocRefAttach({ id, title, mode });
    },
    [],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 顶部：与中间对话顶栏同高（h-14）、同底色、无底线的一行工具条。
          Tab 去掉外框与选中阴影；搜索收成图标，点击后展开无框底线输入。 */}
      <div className="shrink-0 px-3">
        <div className="flex h-14 items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="右栏视图"
            className="flex h-full min-w-0 items-center gap-3"
          >
            {DOC_SIDEBAR_TABS.map(({ value, label, title, icon: Icon }) => {
              const active = tab === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  title={title}
                  onClick={() => onTabChange(value)}
                  className={`inline-flex h-full shrink-0 items-center text-xs font-medium transition-colors ${
                    active
                      ? "text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <span
                    className={`relative inline-flex items-center gap-1.5 py-1.5 ${
                      active
                        ? "after:absolute after:inset-x-0 after:-bottom-0.5 after:h-0.5 after:rounded-full after:bg-foreground/70"
                        : ""
                    }`}
                  >
                    <Icon className="size-3.5" aria-hidden />
                    {label}
                    {value === "outputs" && view.hasNewOutput ? (
                      <span
                        className="size-1.5 rounded-full bg-brand"
                        aria-label="有新产出"
                      />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {tab === "docs" ? (
              <button
                type="button"
                onClick={() => {
                  const next = !searchOpen;
                  setSearchOpen(next);
                  if (next) {
                    window.setTimeout(() => searchInputRef.current?.focus(), 0);
                  } else {
                    setQueryInput("");
                  }
                }}
                title={searchOpen ? "收起搜索" : "搜索文档"}
                aria-expanded={searchOpen}
                className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-foreground/[0.05] hover:text-foreground"
              >
                <span className="sr-only">{searchOpen ? "收起搜索" : "搜索文档"}</span>
                <Search className="size-4" />
              </button>
            ) : null}
            {onCollapse ? (
              <button
                type="button"
                onClick={onCollapse}
                title="收起文档侧栏"
                className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-foreground/[0.05] hover:text-foreground"
              >
                <span className="sr-only">收起文档侧栏</span>
                <PanelRightClose className="size-4" />
              </button>
            ) : null}
            {onClose ? (
              <button
                type="button"
                onClick={onClose}
                title="关闭文档侧栏"
                className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-foreground/[0.05] hover:text-foreground"
              >
                <span className="sr-only">关闭文档侧栏</span>
                <X className="size-4" />
              </button>
            ) : null}
          </div>
        </div>

        {tab === "docs" && searchOpen ? (
          <div className="flex items-center gap-1.5 border-b border-foreground/12 pb-1.5 transition-colors focus-within:border-foreground/30">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              ref={searchInputRef}
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="搜索文档"
              className="min-w-0 flex-1 border-0 bg-transparent py-1 text-xs text-foreground outline-none placeholder:text-muted-foreground"
            />
          </div>
        ) : null}
      </div>

      {tab === "context" ? (
        <ChatContextPanel conversationId={conversationId} sources={sources} />
      ) : tab === "images" ? (
        <ChatImageGalleryPanel />
      ) : tab === "outputs" ? (
        <ChatOutputsPanel
          conversationId={conversationId}
          selectedId={view.outputDocId}
          onSelect={view.onOutputDocChange}
          selectedProposalId={view.outputProposalId}
          onSelectProposal={view.onOutputProposalChange}
          selectedChangeId={view.outputChangeId}
          onSelectChange={view.onOutputChangeChange}
          autoOpen={view.outputAutoOpen}
          onAutoOpenChange={view.onOutputAutoOpenChange}
          newOutputIds={view.newOutputIds}
        />
      ) : selectedId ? (
        // key：换文档必须重挂——预览面持有源码编辑草稿，复用实例会把上一篇的正文带过去。
        <DocPreviewPane key={selectedId} docId={selectedId} onBack={() => setSelectedId(null)} />
      ) : (
        <DocList
          docs={docs}
          loading={listQuery.isPending}
          error={listQuery.error?.message ?? null}
          keyword={keyword}
          copiedKey={copiedKey}
          onCopy={copyText}
          onAttachDoc={(item, mode) => attachDoc(item.id, item.title, mode)}
          onOpen={setSelectedId}
        />
      )}
    </div>
  );
}

/* ---------- 目录列表 ---------- */

function DocList({
  docs,
  loading,
  error,
  keyword,
  copiedKey,
  onCopy,
  onAttachDoc,
  onOpen,
}: {
  docs: DocSummary[];
  loading: boolean;
  error: string | null;
  keyword: string;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => Promise<void>;
  onAttachDoc: (item: DocSummary, mode: ChatDocRefMode) => void;
  onOpen: (id: string) => void;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
      {loading && docs.length === 0 ? (
        <p className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          加载中…
        </p>
      ) : null}

      {error ? (
        <p className="mx-2 mt-1 rounded-lg border border-destructive/30 bg-destructive/[0.04] px-2 py-1.5 text-2xs text-destructive">
          {error}
        </p>
      ) : null}

      {!loading && docs.length === 0 ? (
        <div className="px-2 py-3 text-xs text-muted-foreground">
          {keyword.trim() ? (
            <p>没有匹配的文档</p>
          ) : (
            <p>
              还没有文档。
              <Link
                href="/docs/all"
                className="text-primary underline-offset-2 hover:underline"
              >
                去文档页看看
              </Link>
              ，或把对话里的回答「存为文档」。
            </p>
          )}
        </div>
      ) : null}

      {docs.some((item) => item.inbox) ? (
        <p className="px-2 pt-1 text-2xs text-muted-foreground">
          含草稿：带收件箱图标的是草稿，同样可预览与引用
        </p>
      ) : null}

      <ul className="mt-1 space-y-0.5">
        {docs.map((item) => (
          <DocRow
            key={item.id}
            item={item}
            copied={copiedKey === `row:${item.id}`}
            onAttachDoc={(mode) => onAttachDoc(item, mode)}
            onCopy={() => void onCopy(`row:${item.id}`, item.excerpt)}
            onOpen={() => onOpen(item.id)}
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * 目录里的一行：点击进内嵌预览，悬停给出「引用」。
 *
 * 摘要（excerpt）是服务端从正文算好的纯文本前 140 字——「根据现有文档
 * 快速提问」多数时候引一句摘要就够，不用先打开预览。
 */
function DocRow({
  item,
  copied,
  onAttachDoc,
  onCopy,
  onOpen,
}: {
  item: DocSummary;
  copied: boolean;
  onAttachDoc: (mode: ChatDocRefMode) => void;
  onCopy: () => void;
  onOpen: () => void;
}) {
  return (
    <li className="group/item relative flex items-start gap-2 rounded-lg px-2 py-2 transition-colors hover:bg-foreground/[0.04]">
      <button
        type="button"
        onClick={onOpen}
        title="预览这份文档"
        className="flex min-w-0 flex-1 items-start gap-2 text-left"
      >
        {item.inbox ? (
          <Inbox className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-medium text-foreground">
            {item.title}
          </span>
          <span className="mt-0.5 block truncate text-2xs font-normal text-muted-foreground">
            {item.excerpt || "（还没有正文）"}
          </span>
        </span>
        <span className="shrink-0 pt-0.5 text-3xs text-muted-foreground/70">
          {formatRelativeTime(item.updatedAt)}
        </span>
      </button>

      {/* 悬停操作：整篇带入 / 引用检索 / 复制摘要。 */}
      <span className="absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded-md border border-foreground/[0.08] bg-card p-0.5 opacity-0 shadow-panel transition-opacity group-hover/item:opacity-100 focus-within:opacity-100">
        <button
          type="button"
          onClick={() => onAttachDoc("full")}
          title="整篇带入上下文（全文随下一条消息发送）"
          className="rounded p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
        >
          <span className="sr-only">整篇带入上下文</span>
          <BookOpen className="size-3" />
        </button>
        <button
          type="button"
          onClick={() => onAttachDoc("reference")}
          title="引用给 AI 检索（只给文档信息，由 AI 决定是否读取全文）"
          className="rounded p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
        >
          <span className="sr-only">引用给 AI 检索</span>
          <Quote className="size-3" />
        </button>
        <button
          type="button"
          onClick={onCopy}
          title="复制摘要"
          className="rounded p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
        >
          <span className="sr-only">复制摘要</span>
          {copied ? (
            <Check className="size-3 text-brand" />
          ) : (
            <Copy className="size-3" />
          )}
        </button>
      </span>
    </li>
  );
}
