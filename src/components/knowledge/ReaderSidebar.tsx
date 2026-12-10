"use client";

import Link from "next/link";
import {
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Link2,
  ListTree,
  Network,
  Sparkles,
} from "lucide-react";

import { DocOutline } from "@/components/docs/DocOutline";
import { formatRelativeTime } from "@/lib/format";
import type { ReaderNav, ReaderNavItem } from "@/lib/documents/reader-nav";
import { cn } from "@/lib/utils";

import { useReaderContext, type ReaderTab } from "./ReaderContext";
import { useReaderOutline } from "./reader-outline";

/**
 * 阅读镜头左栏：目录 / 同空间 / 关系。
 *
 * 三件事都在同一个左栏完成，阅读时不必退出当前文档：
 * - 目录由 DocEditor 派生后经 context 发布到这里；
 * - 同空间来自服务端（Wiki 分类或文档目录）；
 * - 关系给出反链、相关文档与图谱入口。
 */
export function ReaderSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const reader = useReaderContext();
  const outlineState = useReaderOutline();
  if (!reader) return null;
  const { docId, nav, tab, setTab } = reader;
  // 旧文档的大纲可能还留在 store 里：docId 不匹配就当作空，避免串目录。
  const outline = outlineState.docId === docId ? outlineState.items : [];
  const outlineSignature = outlineState.docId === docId ? outlineState.signature : "";

  const tabs: Array<{ key: ReaderTab; label: string; icon: typeof ListTree; count?: number }> = [
    { key: "outline", label: "目录", icon: ListTree, count: outline.length },
    { key: "space", label: "同空间", icon: FolderOpen, count: nav.items.length },
    { key: "relations", label: "关系", icon: Network, count: nav.backlinks?.length },
  ];

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div
        role="tablist"
        aria-label="阅读导航"
        className="flex shrink-0 items-center gap-0.5 rounded-lg border border-foreground/10 bg-card/70 p-0.5"
      >
        {tabs.map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(item.key)}
              className={cn(
                "inline-flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 text-2xs font-medium transition",
                active
                  ? "bg-brand/10 text-foreground"
                  : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
              )}
            >
              <Icon className="size-3" aria-hidden />
              <span className="truncate">{item.label}</span>
              {item.count ? (
                <span className="rounded-full bg-brand/15 px-1 text-3xs tabular-nums text-foreground">
                  {item.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      <div className="mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6 pr-1 [scrollbar-gutter:stable]">
        {tab === "outline" ? (
          <DocOutline items={outline} signature={outlineSignature} />
        ) : tab === "space" ? (
          <SameSpaceList nav={nav} docId={docId} onNavigate={onNavigate} />
        ) : (
          <Relations docId={docId} backlinks={nav.backlinks ?? []} onNavigate={onNavigate} />
        )}
      </div>
    </div>
  );
}

function SameSpaceList({
  nav,
  docId,
  onNavigate,
}: {
  nav: ReaderNav;
  docId: string;
  onNavigate?: () => void;
}) {
  return (
    <div className="space-y-3">
      <div>
        <p className="flex items-center gap-1.5 px-2 text-3xs font-medium tracking-wide text-muted-foreground">
          <FolderOpen className="size-3.5" aria-hidden />
          {nav.group?.name ?? "当前范围"}
        </p>
        <p className="mt-0.5 px-2 text-3xs text-muted-foreground/70">
          {nav.items.length > 0 ? `${nav.items.length} 篇可切换` : "没有同组文档"}
        </p>
      </div>

      {nav.prev || nav.next ? (
        <div className="grid grid-cols-2 gap-1.5">
          <NeighborLink direction="prev" item={nav.prev} />
          <NeighborLink direction="next" item={nav.next} />
        </div>
      ) : null}

      {nav.items.length > 0 ? (
        <ul className="space-y-0.5">
          {nav.items.map((item) => {
            const current = item.id === docId;
            return (
              <li key={item.id}>
                <Link
                  href={`/docs/${item.id}`}
                  onClick={onNavigate}
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    "flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition",
                    current
                      ? "bg-brand/10 font-medium text-foreground"
                      : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  <span className="shrink-0 text-3xs tabular-nums opacity-60">
                    {formatRelativeTime(item.updatedAt)}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function NeighborLink({
  direction,
  item,
}: {
  direction: "prev" | "next";
  item?: ReaderNavItem;
}) {
  if (!item) {
    return <span className="rounded-lg border border-dashed border-foreground/10 px-2 py-1.5" />;
  }
  const Icon = direction === "prev" ? ChevronLeft : ChevronRight;
  const label = direction === "prev" ? "上一篇" : "下一篇";
  return (
    <Link
      href={`/docs/${item.id}`}
      title={`${label}：${item.title}`}
      className={cn(
        "flex min-w-0 items-center gap-1 rounded-lg border border-foreground/10 bg-card/60 px-2 py-1.5 text-2xs text-muted-foreground transition hover:border-foreground/25 hover:text-foreground",
        direction === "next" && "flex-row-reverse text-right",
      )}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-3xs text-muted-foreground/70">{label}</span>
        <span className="block truncate">{item.title}</span>
      </span>
    </Link>
  );
}

function Relations({
  docId,
  backlinks,
  onNavigate,
}: {
  docId: string;
  backlinks: ReaderNavItem[];
  onNavigate?: () => void;
}) {
  const from = encodeURIComponent(`/docs/${docId}`);
  return (
    <div className="space-y-3">
      <p className="px-2 text-3xs leading-relaxed text-muted-foreground">
        关系是正文之外的补充表达：谁链入本文、语义上靠近哪些文档、以及在图谱里的位置。
      </p>

      <div>
        <p className="flex items-center gap-1.5 px-2 text-3xs font-medium tracking-wide text-muted-foreground">
          <Link2 className="size-3.5" aria-hidden />
          链入此页 · {backlinks.length}
        </p>
        {backlinks.length > 0 ? (
          <ul className="mt-1 space-y-0.5">
            {backlinks.map((item) => (
              <li key={item.id}>
                <Link
                  href={`/docs/${item.id}`}
                  onClick={onNavigate}
                  className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition hover:bg-foreground/[0.04] hover:text-foreground"
                >
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  <span className="shrink-0 text-3xs tabular-nums opacity-60">
                    {formatRelativeTime(item.updatedAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 px-2 text-3xs text-muted-foreground/70">还没有文档链入本文</p>
        )}
      </div>

      <ul className="space-y-0.5 border-t border-foreground/[0.08] pt-2">
        <li>
          <a
            href="#related-docs"
            onClick={onNavigate}
            className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition hover:bg-foreground/[0.04] hover:text-foreground"
          >
            <Sparkles className="size-3.5 shrink-0" aria-hidden />
            相关文档（语义近邻）
          </a>
        </li>
        <li>
          <Link
            href={`/docs/graph?from=${from}&doc=${docId}`}
            onClick={onNavigate}
            className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition hover:bg-foreground/[0.04] hover:text-foreground"
          >
            <Network className="size-3.5 shrink-0" aria-hidden />
            在知识图谱中查看邻域
          </Link>
        </li>
        <li>
          <a
            href="#backlinks"
            onClick={onNavigate}
            className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition hover:bg-foreground/[0.04] hover:text-foreground"
          >
            <Link2 className="size-3.5 shrink-0" aria-hidden />
            查看完整反链区
          </a>
        </li>
      </ul>
    </div>
  );
}
