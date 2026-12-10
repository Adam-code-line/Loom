"use client";

import Link from "next/link";
import { ChevronLeft, ChevronRight, FolderOpen } from "lucide-react";

import { formatRelativeTime } from "@/lib/format";
import type { ReaderNav, ReaderNavItem } from "@/lib/documents/reader-nav";
import { cn } from "@/lib/utils";

/**
 * 同组文档的扁平列表：知识树取不到归属时的回退（普通未归档文档、
 * 共享文档、库里还没有主题页）。保持原来的分组 + 上一篇/下一篇体验。
 */
export function ReaderFlatNav({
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
