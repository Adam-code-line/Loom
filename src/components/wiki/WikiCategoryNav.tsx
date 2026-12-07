import Link from "next/link";
import { BookOpen, FolderTree } from "lucide-react";

import { CategoryMark } from "@/components/wiki/CategoryMark";
import { categoryAccentVar } from "@/lib/wiki/style";
import type { WikiCatalogPage } from "@/components/wiki/types";
import type { TopicCategory } from "@/lib/wiki/topics";
import { cn } from "@/lib/utils";

/**
 * 左栏分类导航（≥1280px 常驻）+ 中栏顶部的横向分类筛选（<1280px）。
 *
 * 分类只有这一处入口：主题瓦片不再重复挂分类 chip（方案 §五）。
 * 纯链接，沿用 `?cat=` 服务端筛选，不引入客户端状态。
 */

function navItemClass(active: boolean) {
  return cn(
    "flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition",
    active
      ? "bg-secondary/70 text-foreground"
      : "text-muted-foreground hover:bg-secondary/40 hover:text-foreground",
  );
}

export function WikiCategoryNav({
  categories,
  topicCount,
  activeCategory,
  indexPages,
}: {
  categories: TopicCategory[];
  topicCount: number;
  activeCategory?: string;
  indexPages: WikiCatalogPage[];
}) {
  if (categories.length === 0 && indexPages.length === 0) return null;
  return (
    <aside className="hidden xl:block print:hidden">
      <nav className="sticky top-24 space-y-5" aria-label="主题分类与索引">
        {categories.length > 0 ? (
          <div>
            <p className="px-2 text-3xs font-medium tracking-wide text-muted-foreground">分类</p>
            <ul className="mt-1.5 space-y-0.5">
              <li>
                <Link
                  href="/docs/wiki"
                  aria-current={activeCategory ? undefined : "page"}
                  className={navItemClass(!activeCategory)}
                >
                  <span className="flex items-center gap-2">
                    <FolderTree className="size-3.5 shrink-0 opacity-60" aria-hidden />
                    全部主题
                  </span>
                  <span className="text-3xs tabular-nums opacity-60">{topicCount}</span>
                </Link>
              </li>
              {categories.map((item) => (
                <li key={item.key}>
                  <Link
                    href={`/docs/wiki?cat=${encodeURIComponent(item.key)}`}
                    aria-current={activeCategory === item.key ? "page" : undefined}
                    className={navItemClass(activeCategory === item.key)}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <CategoryMark
                        categoryKey={item.key}
                        categoryName={item.name}
                        className="size-4 rounded"
                      />
                      <span className="truncate">{item.name}</span>
                    </span>
                    <span className="shrink-0 text-3xs tabular-nums opacity-60">{item.docCount}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {indexPages.length > 0 ? (
          <div>
            <p className="px-2 text-3xs font-medium tracking-wide text-muted-foreground">索引页</p>
            <ul className="mt-1.5 space-y-0.5">
              {indexPages.map((page) => (
                <li key={page.id}>
                  <Link
                    href={`/docs/${page.id}`}
                    className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition hover:bg-secondary/40 hover:text-foreground"
                  >
                    <BookOpen className="size-3.5 shrink-0 opacity-60" aria-hidden />
                    <span className="truncate">{page.title}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </nav>
    </aside>
  );
}

/** 1024–1279px 的横排分类筛选（左栏隐藏时接管导航职责）。 */
export function WikiCategoryChips({
  categories,
  topicCount,
  activeCategory,
  indexPages,
  className,
}: {
  categories: TopicCategory[];
  topicCount: number;
  activeCategory?: string;
  indexPages: WikiCatalogPage[];
  className?: string;
}) {
  if (categories.length === 0 && indexPages.length === 0) return null;
  return (
    <div className={cn("space-y-2 print:hidden", className)}>
      {categories.length > 0 ? (
        <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
          <Chip href="/docs/wiki" label="全部" count={topicCount} active={!activeCategory} />
          {categories.map((item) => (
            <Chip
              key={item.key}
              href={`/docs/wiki?cat=${encodeURIComponent(item.key)}`}
              label={item.name}
              count={item.docCount}
              active={activeCategory === item.key}
              accent={categoryAccentVar(item.key)}
            />
          ))}
        </div>
      ) : null}
      {indexPages.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground">
          <span>索引页</span>
          {indexPages.map((page) => (
            <Link key={page.id} href={`/docs/${page.id}`} className="hover:text-foreground hover:underline">
              {page.title}
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Chip({
  href,
  label,
  count,
  active,
  accent,
}: {
  href: string;
  label: string;
  count: number;
  active: boolean;
  accent?: string;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2 py-1 text-2xs transition",
        active
          ? "border-brand/40 bg-brand/10 text-brand"
          : "border-foreground/12 bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground",
      )}
    >
      {accent ? (
        <span
          aria-hidden
          className="size-1.5 rounded-full"
          style={{ background: `hsl(var(${accent}))` }}
        />
      ) : null}
      {label}
      <span className="tabular-nums opacity-60">{count}</span>
    </Link>
  );
}
