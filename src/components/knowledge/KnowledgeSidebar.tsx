import type { ReactNode } from "react";
import Link from "next/link";
import {
  Clock,
  Compass,
  FileText,
  FolderTree,
  Home,
  Inbox,
  Images,
  ListTodo,
  Network,
  Scale,
  Search,
  Star,
  Wrench,
} from "lucide-react";

import { CategoryMark } from "@/components/wiki/CategoryMark";
import { categoryHref, wikiHref } from "@/lib/wiki/navigation";
import type { KnowledgeBadges } from "@/lib/wiki/load";
import { categoryAccentVar } from "@/lib/wiki/style";
import type { TopicCard, TopicCategory } from "@/lib/wiki/topics";
import { cn } from "@/lib/utils";

/** 知识区当前所处的视图，用于左栏「探索」组高亮。 */
export type KnowledgeView =
  | "home"
  | "topics"
  | "docs"
  | "graph"
  | "gallery"
  | "search"
  | "updates"
  | "unfiled"
  | "adjudications";

/**
 * 知识区统一左栏（知识库 / 全部文档 / 图谱共用）。
 *
 * 分组固定：探索 → 上下文（分区内分类 / 目录树 / 其他）→ 常用页面 → 维护与任务。
 * 上下文组由调用方注入，保证「去哪」始终在同一个位置。
 * ≥1280px 常驻吸顶，分区控件由内容区 Tab 条承担；更窄时收进「浏览导航」折叠条，
 * 分区控件（header）只在这里出现。
 */
export function KnowledgeSidebar({
  header,
  section,
  view,
  categories,
  activeCategory,
  indexTree,
  context,
  contextTitle,
  contextIcon,
  commonPages = [],
  unfiledCount = 0,
  badges,
}: {
  /** 窄屏顶部的上下文控件（知识库传分区选择器）。 */
  header?: ReactNode;
  /** 当前分区 key；全部文档 / 图谱可不传。 */
  section?: string;
  view: KnowledgeView;
  /** 分区内分类；传了就在上下文位置渲染分类筛选。 */
  categories?: TopicCategory[];
  activeCategory?: string;
  /** 知识目录（Wiki 统一索引树投影）：主目录，分类只做筛选。 */
  indexTree?: ReactNode;
  /** 自定义上下文（全部文档传目录树，图谱可传图层说明）。 */
  context?: ReactNode;
  contextTitle?: string;
  contextIcon?: ReactNode;
  commonPages?: TopicCard[];
  unfiledCount?: number;
  /** 任务台角标：待签收提案数与收件箱草稿数（所有知识页统一装配）。 */
  badges: KnowledgeBadges;
}) {
  return (
    <div className="min-w-0 print:hidden">
      <aside className="hidden self-start xl:sticky xl:top-[var(--knowledge-sticky-top,122px)] xl:flex xl:max-h-[calc(100dvh_-_var(--knowledge-sticky-top,122px))] xl:flex-col">
        <nav
          aria-label="知识区导航"
          className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain pb-6 pr-1 scrollbar-hidden"
        >
          <SidebarGroup title="探索" icon={<Compass className="size-3.5" />}>
            <SidebarLink
              href={wikiHref({ section })}
              icon={<Home className="size-3.5" />}
              label="知识库首页"
              active={view === "home"}
            />
            <SidebarLink
              href={wikiHref({ section, view: "all" })}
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
              href="/docs/gallery"
              icon={<Images className="size-3.5" />}
              label="图片画廊"
              active={view === "gallery"}
              title="浏览文档附图：剪藏配图与上传插图，可回到来源文档"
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
          </SidebarGroup>

          {indexTree ? (
            <SidebarGroup title="知识目录" icon={<FolderTree className="size-3.5" />}>
              <li className="-mx-1">{indexTree}</li>
            </SidebarGroup>
          ) : null}

          {categories && categories.length > 0 ? (
            <SidebarGroup title="分类" icon={<FolderTree className="size-3.5" />}>
              {categories.map((category) => {
                const active = activeCategory === category.key;
                return (
                  <li key={category.key}>
                    <Link
                      href={categoryHref(category.key, { section })}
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

          <SidebarGroup title="维护与任务" icon={<Wrench className="size-3.5" />}>
            <SidebarLink
              href="/docs/wiki/unfiled"
              icon={<Inbox className="size-3.5" />}
              label="待整理"
              count={unfiledCount}
              active={view === "unfiled"}
              title="盘点还没有被任何主题页覆盖的正文文档"
            />
            <SidebarLink
              href="/docs/wiki/structure"
              icon={<FolderTree className="size-3.5" />}
              label="索引结构"
              title="可视化维护索引 → 主题的归属与顺序"
            />
            <SidebarLink
              href="/docs/wiki/adjudications"
              icon={<Scale className="size-3.5" />}
              label="待裁决"
              active={view === "adjudications"}
              title="文档里的「待确认」与行内标记汇总在这里，由你判断；不会自动改文档"
            />
            <SidebarLink
              href="/today"
              icon={<ListTodo className="size-3.5" />}
              label="工作台"
              count={badges.pendingProposals}
              title={`待签收（${badges.pendingProposals}）、收件箱整理（${badges.inboxDrafts}）与任务历史都在工作台；派发任务请在对话里说`}
            />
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
            <MobileLink href={wikiHref({ section })} label="首页" active={view === "home"} />
            <MobileLink
              href={wikiHref({ section, view: "all" })}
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
              href="/docs/gallery"
              label="图片画廊"
              active={view === "gallery"}
              icon={<Images className="size-3" />}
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
            <MobileLink
              href="/docs/wiki/structure"
              label="索引结构"
              icon={<FolderTree className="size-3" />}
            />
            <MobileLink
              href="/docs/wiki/adjudications"
              label="待裁决"
              active={view === "adjudications"}
              icon={<Scale className="size-3" />}
            />
          </div>

          {indexTree ? (
            <div className="border-t border-foreground/[0.08] pt-2.5">
              <p className="mb-1 flex items-center gap-1.5 px-1 text-3xs font-medium tracking-wide text-muted-foreground">
                <FolderTree className="size-3" aria-hidden />
                知识目录
              </p>
              {indexTree}
            </div>
          ) : null}

          {categories && categories.length > 0 ? (
            <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
              <MobileCategory
                href={wikiHref({ section })}
                label="全部"
                active={!activeCategory}
              />
              {categories.map((category) => (
                <MobileCategory
                  key={category.key}
                  href={categoryHref(category.key, { section })}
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
  title,
}: {
  href: string;
  icon: ReactNode;
  label: string;
  count?: number;
  active?: boolean;
  title?: string;
}) {
  return (
    <li>
      <Link
        href={href}
        title={title}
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
