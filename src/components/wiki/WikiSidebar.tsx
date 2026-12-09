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
import { categoryAccentVar } from "@/lib/wiki/style";
import { categoryHref, wikiHref } from "@/lib/wiki/navigation";
import type { TopicCard, TopicCategory } from "@/lib/wiki/topics";
import { cn } from "@/lib/utils";

/**
 * Wiki 左栏常驻导航（docs/Wiki主界面重构方案.md §6.3）。
 *
 * 四组：探索 / 本空间分类 / 常用页面 / 工具与维护。
 * 纯链接，不引入客户端状态；当前分类与门户视图由服务端参数高亮。
 * ≥1280px 吸顶在空间 Tab 之下；更窄的断点由 WikiShell 的移动导航接管。
 */
export function WikiSidebar({
  space,
  categories,
  activeCategory,
  view,
  commonPages,
  indexPages,
  pendingCount,
  unfiledCount,
}: {
  space: string;
  categories: TopicCategory[];
  activeCategory?: string;
  view: "portal" | "all";
  commonPages: TopicCard[];
  indexPages: WikiCatalogPage[];
  pendingCount: number;
  unfiledCount: number;
}) {
  const homeActive = !activeCategory && view === "portal";
  const topicsActive = !activeCategory && view === "all";

  return (
    // 固定高度 sticky 面板（与文档评论侧栏同款）：吸顶元素自带确定高度，
    // 内部只留一个滚动区。高度用 max-h 而不是 h——内容短时面板跟着内容收，
    // 不强行把页面撑到一屏高（否则首页会凭空出现滚动条）。
    // top 取真实初始位置：Header 57 + 空间 Tab 49 + 壳的 pt-4 16 = 122px，
    // 与 top 对齐后从第一像素就固定，不会先跟一段。
    <aside className="hidden min-w-0 self-start xl:sticky xl:top-[122px] xl:flex xl:max-h-[calc(100dvh-122px)] xl:flex-col print:hidden">
      <nav
        aria-label="知识库导航"
        className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain pb-6 pr-1 [scrollbar-gutter:stable]"
      >
        <SidebarGroup title="探索" icon={<Compass className="size-3.5" />}>
          <SidebarLink
            href={wikiHref({ space })}
            icon={<Home className="size-3.5" />}
            label="首页"
            active={homeActive}
          />
          <SidebarLink
            href={wikiHref({ space, view: "all" })}
            icon={<FolderTree className="size-3.5" />}
            label="全部主题"
            active={topicsActive}
          />
          <SidebarLink
            href="/docs/all"
            icon={<FileText className="size-3.5" />}
            label="全部文档"
          />
          <SidebarLink
            href="/docs/graph"
            icon={<Network className="size-3.5" />}
            label="图谱"
          />
          <SidebarLink
            href="/docs/wiki/search"
            icon={<Search className="size-3.5" />}
            label="搜索"
          />
          <SidebarLink
            href="/docs/wiki/updates"
            icon={<Clock className="size-3.5" />}
            label="最近更改"
          />
          <SidebarLink
            href={`${wikiHref({ space })}#wiki-unfiled`}
            icon={<Inbox className="size-3.5" />}
            label="待整理"
            count={unfiledCount}
          />
        </SidebarGroup>

        {categories.length > 0 ? (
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
          <li className="px-2 text-3xs text-muted-foreground">完整索引</li>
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
