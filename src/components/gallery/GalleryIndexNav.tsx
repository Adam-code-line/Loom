import Link from "next/link";
import { FolderTree } from "lucide-react";

import { galleryHref, type GalleryUrlState } from "@/lib/media/gallery-href";
import type { WikiIndexNav, WikiNavIndex } from "@/lib/wiki/index-nav";
import { cn } from "@/lib/utils";

/**
 * 画廊左栏「知识目录」：统一索引树的扁平投影。
 *
 * 与 Wiki 首页的树导航不同，这里的每个索引节点是**筛选开关**（`?idx=`），
 * 不是跳到索引页——画廊回答"这个分支下有哪些图"。树的来源仍是同一份
 * `buildWikiIndexNav`，不另造结构。
 */
export function GalleryIndexNav({
  nav,
  state,
}: {
  nav: WikiIndexNav;
  state: GalleryUrlState;
}) {
  const rows = flattenIndexes(nav.roots);
  if (rows.length === 0) {
    return (
      <p className="px-2 py-1 text-3xs leading-relaxed text-muted-foreground">
        还没有索引页。签收主题并放进索引后，这里可以按分支筛图。
      </p>
    );
  }
  return (
    <ul className="space-y-0.5">
      {rows.map((row) => {
        const active = state.idx === row.id;
        return (
          <li key={row.id}>
            <Link
              href={galleryHref({ ...state, idx: active ? null : row.id })}
              aria-current={active ? "true" : undefined}
              className={cn(
                "flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition",
                active
                  ? "bg-secondary/70 text-foreground"
                  : "text-muted-foreground hover:bg-secondary/40 hover:text-foreground",
              )}
              style={{ paddingLeft: `${8 + row.depth * 12}px` }}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <FolderTree className="size-3.5 shrink-0 opacity-60" aria-hidden />
                <span className="truncate">{row.title}</span>
              </span>
              <span className="shrink-0 text-3xs tabular-nums opacity-60">{row.topicCount}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

interface FlatIndexRow {
  id: string;
  title: string;
  depth: number;
  topicCount: number;
}

function flattenIndexes(roots: WikiNavIndex[]): FlatIndexRow[] {
  const rows: FlatIndexRow[] = [];
  const walk = (node: WikiNavIndex, depth: number) => {
    rows.push({ id: node.id, title: node.title, depth, topicCount: node.topicCount });
    for (const child of node.children) {
      if (child.kind === "index") walk(child, depth + 1);
    }
  };
  for (const root of roots) walk(root, 0);
  return rows;
}

/** 当前 `?idx=` 对应的索引标题（页面副标题与筛选 chip 用）。 */
export function findIndexTitle(nav: WikiIndexNav, id: string | null): string | undefined {
  if (!id) return undefined;
  return flattenIndexes(nav.roots).find((row) => row.id === id)?.title;
}
