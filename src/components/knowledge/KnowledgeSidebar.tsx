import type { ReactNode } from "react";
import Link from "next/link";
import {
  BookOpen,
  Clock,
  Compass,
  FileText,
  FolderTree,
  Home,
  Inbox,
  Network,
  Search,
  Star,
  Wrench,
} from "lucide-react";

import { CategoryMark } from "@/components/wiki/CategoryMark";
import { IndexRebuildButton } from "@/components/wiki/IndexRebuildButton";
import type { WikiCatalogPage } from "@/components/wiki/types";
import { categoryHref, wikiHref } from "@/lib/wiki/navigation";
import { categoryAccentVar } from "@/lib/wiki/style";
import type { TopicCard, TopicCategory } from "@/lib/wiki/topics";
import { cn } from "@/lib/utils";

/** 知识区当前所处的视图，用于左栏「探索」组高亮。 */
export type KnowledgeView =
  | "home"
  | "topics"
  | "docs"
  | "graph"
  | "search"
  | "updates"
  | "unfiled";

/**
 * 知识区统一左栏（知识库 / 全部文档 / 图谱共用）。
 *
 * 分组固定：探索 → 上下文（本空间分类 / 目录树 / 其他）→ 常用页面 → 工具与维护。
 * 上下文组由调用方注入，保证「去哪」始终在同一个位置。
 * ≥1280px 常驻吸顶；更窄时收进「浏览导航」折叠条。
 */
export function KnowledgeSidebar({
  header,
  space,
  view,
  categories,
  activeCategory,
  context,
  contextTitle,
  contextIcon,
  commonPages = [],
  indexPages = [],
  pendingCount = 0,
  unfiledCount = 0,
}: {
  /** 左栏顶部的上下文控件（知识库传空间选择器）。 */
  header?: ReactNode;
  /** 当前知识空间；全部文档 / 图谱可不传。 */
  space?: string;
  view: KnowledgeView;
  /** 本空间分类；传了就在上下文位置渲染分类列表。 */
  categories?: TopicCategory[];
  activeCategory?: string;
  /** 自定义上下文（全部文档传目录树，图谱可传图层说明）。 */
  context?: ReactNode;
  contextTitle?: string;
  contextIcon?: ReactNode;
  commonPages?: TopicCard[];
  indexPages?: WikiCatalogPage[];
  pendingCount?: number;
  unfiledCount?: number;
}) {
  return (
    <div className="min-w-0 print:hidden">
      <aside className="hidden self-start xl:sticky xl:top-[var(--knowledge-sticky-top,122px)] xl:flex xl:max-h-[calc(100dvh_-_var(--knowledge-sticky-top,122px))] xl:flex-col">
        <nav
          aria-label="知识区导航"
          className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain pb-6 pr-1 scrollbar-hidden"
        >
          {header ? <div>{header}</div> : null}
          <SidebarGroup title="探索" icon={<Compass className="size-3.5" />}>
            <SidebarLink
              href={wikiHref({ space })}
              icon={<Home className="size-3.5" />}
              label="知识库首页"
              active={view === "home"}
            />
            <SidebarLink
              href={wikiHref({ space, view: "all" })}
              icon={<FolderTree className="size-3.5" />}
              label="全部主题"
              active={view === "topics"}
            />
            <SidebarLink
              href="/docs/all"
              icon={<FileText className="size-3.5" />}
              label="全部文档"
              active={view === "docs"}
            />
            <SidebarLink
              href="/docs/graph"
              icon={<Network className="size-3.5" />}
              label="图谱"
              active={view === "graph"}
            />
            <SidebarLink
              href="/docs/wiki/search"
              icon={<Search className="size-3.5" />}
              label="搜索"
              active={view === "search"}
            />
            <SidebarLink
              href="/docs/wiki/updates"
              icon={<Clock className="size-3.5" />}
              label="最近更改"
              active={view === "updates"}
            />
            <SidebarLink
              href="/docs/wiki/unfiled"
              icon={<Inbox className="size-3.5" />}
              label="待整理"
              count={unfiledCount}
              active={view === "unfiled"}
            />
          </SidebarGroup>

          {categories && categories.length > 0 ? (
            <SidebarGroup title="本空间分类" icon={<FolderTree className="size-3.5" />}>
              {categories.map((category) => {
                const active = activeCategory === category.key;
                return (
                  <li key={category.key}>
                    <Link
                      href={categoryHref(category.key)}
                      aria-current={active ? "page" : undefined}
                      className={navItemClass(active)}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <CategoryMark
                          categoryKey={category.key}
                          categoryName={category.name}
                          className="size-4 rounded"
                        />
                        <span className="truncate">{category.name}</span>
                      </span>
                      <span className="shrink-0 text-3xs tabular-nums opacity-60">
                        {category.docCount}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </SidebarGroup>
          ) : context ? (
            <div>
              {contextTitle ? (
                <p className="flex items-center gap-1.5 px-2 text-3xs font-medium tracking-wide text-muted-foreground">
                  {contextIcon ?? <FolderTree className="size-3.5" />}
                  {contextTitle}
                </p>
              ) : null}
              <div className={contextTitle ? "mt-1.5" : undefined}>{context}</div>
            </div>
          ) : null}

          {commonPages.length > 0 ? (
            <SidebarGroup title="常用页面" icon={<Star className="size-3.5" />}>
              {commonPages.map((card) => (
                <li key={card.id}>
                  <Link href={`/docs/${card.id}`} className={navItemClass(false)}>
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 rounded-full"
                        style={{ background: `hsl(var(${categoryAccentVar(card.categoryKey)}))` }}
                      />
                      <span className="truncate">{card.title}</span>
                    </span>
                    <span className="shrink-0 text-3xs tabular-nums opacity-60">
                      {card.sourceCount}
                    </span>
                  </Link>
                </li>
              ))}
              <li className="px-2 pt-0.5 text-3xs text-muted-foreground">置顶与高引用</li>
            </SidebarGroup>
          ) : null}

          <SidebarGroup title="工具与维护" icon={<Wrench className="size-3.5" />}>
            {indexPages.length > 0 ? (
              <li className="px-2 text-3xs text-muted-foreground">完整索引</li>
            ) : null}
            {indexPages.map((page) => (
              <li key={page.id}>
                <Link href={`/docs/${page.id}`} className={navItemClass(false)}>
                  <span className="flex min-w-0 items-center gap-2">
                    <BookOpen className="size-3.5 shrink-0 opacity-60" aria-hidden />
                    <span className="truncate">{page.title}</span>
                  </span>
                </Link>
              </li>
            ))}
            <li className="px-1 pt-1">
              <IndexRebuildButton className="w-full justify-center" />
            </li>
            {pendingCount > 0 ? (
              <li className="px-2 pt-0.5 text-3xs text-muted-foreground">
                {pendingCount} 组文档等待编译
              </li>
            ) : null}
          </SidebarGroup>
        </nav>
      </aside>

      <details className="group mb-4 rounded-xl border border-foreground/10 bg-card/60 xl:hidden">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs text-foreground [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-1.5">
            <Compass className="size-3.5 text-muted-foreground" aria-hidden />
            浏览导航
          </span>
          <span className="flex items-center gap-1.5 text-3xs text-muted-foreground">
            {categories && categories.length > 0 ? `${categories.length} 个分类` : "知识区"}
            <svg
              className="size-3 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none"
              viewBox="0 0 12 12"
              fill="none"
              aria-hidden
            >
              <path d="m3 4.5 3 3 3-3" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          </span>
        </summary>
        <div className="space-y-2.5 border-t border-foreground/[0.08] px-3 py-2.5">
          {header ? <div>{header}</div> : null}
          <div className="flex flex-wrap gap-1.5">
            <MobileLink href={wikiHref({ space })} label="首页" active={view === "home"} />
            <MobileLink
              href={wikiHref({ space, view: "all" })}
              label="全部主题"
              active={view === "topics"}
              icon={<FolderTree className="size-3" />}
            />
            <MobileLink
              href="/docs/all"
              label="全部文档"
              active={view === "docs"}
              icon={<FileText className="size-3" />}
            />
            <MobileLink
              href="/docs/graph"
              label="图谱"
              active={view === "graph"}
              icon={<Network className="size-3" />}
            />
            <MobileLink
              href="/docs/wiki/search"
              label="搜索"
              active={view === "search"}
              icon={<Search className="size-3" />}
            />
            <MobileLink
              href="/docs/wiki/updates"
              label="最近更改"
              active={view === "updates"}
              icon={<Clock className="size-3" />}
            />
            <MobileLink
              href="/docs/wiki/unfiled"
              label={unfiledCount > 0 ? `待整理 ${unfiledCount}` : "待整理"}
              active={view === "unfiled"}
              icon={<Inbox className="size-3" />}
            />
          </div>

          {categories && categories.length > 0 ? (
            <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
              <MobileCategory
                href={wikiHref({ space })}
                label="全部"
                active={!activeCategory}
              />
              {categories.map((category) => (
                <MobileCategory
                  key={category.key}
                  href={categoryHref(category.key)}
                  label={category.name}
                  count={category.docCount}
                  accent={categoryAccentVar(category.key)}
                  active={activeCategory === category.key}
                />
              ))}
            </div>
          ) : context ? (
            <div className="border-t border-foreground/[0.08] pt-2.5">{context}</div>
          ) : null}
        </div>
      </details>
    </div>
  );
}

function SidebarGroup({
  title,
  icon,
  children,
}: {
  title: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <div>
      <p className="flex items-center gap-1.5 px-2 text-3xs font-medium tracking-wide text-muted-foreground">
        {icon}
        {title}
      </p>
      <ul className="mt-1.5 space-y-0.5">{children}</ul>
    </div>
  );
}

function SidebarLink({
  href,
  icon,
  label,
  count,
  active,
}: {
  href: string;
  icon: ReactNode;
  label: string;
  count?: number;
  active?: boolean;
}) {
  return (
    <li>
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        className={navItemClass(Boolean(active))}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 opacity-60">{icon}</span>
          <span className="truncate">{label}</span>
        </span>
        {typeof count === "number" && count > 0 ? (
          <span className="shrink-0 text-3xs tabular-nums opacity-60">{count}</span>
        ) : null}
      </Link>
    </li>
  );
}

function navItemClass(active: boolean): string {
  return cn(
    "flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition",
    active
      ? "bg-secondary/70 text-foreground"
      : "text-muted-foreground hover:bg-secondary/40 hover:text-foreground",
  );
}

const CHIP_CLASS =
  "inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2 py-1 text-2xs transition";

function MobileLink({
  href,
  label,
  icon,
  active,
}: {
  href: string;
  label: string;
  icon?: ReactNode;
  active?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        CHIP_CLASS,
        active
          ? "border-brand/40 bg-brand/10 text-brand"
          : "border-foreground/12 bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground",
      )}
    >
      {icon ?? <Home className="size-3" />}
      {label}
    </Link>
  );
}

function MobileCategory({
  href,
  label,
  count,
  accent,
  active,
}: {
  href: string;
  label: string;
  count?: number;
  accent?: string;
  active: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        CHIP_CLASS,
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
      ) : (
        <FolderTree className="size-3" aria-hidden />
      )}
      {label}
      {typeof count === "number" ? <span className="tabular-nums opacity-60">{count}</span> : null}
    </Link>
  );
}
