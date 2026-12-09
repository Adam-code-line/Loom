import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronDown, Compass, FileText, FolderTree, Home, Inbox, Network } from "lucide-react";

import { WikiSidebar } from "@/components/wiki/WikiSidebar";
import { WikiSpaceTabs } from "@/components/wiki/WikiSpaceTabs";
import type { WikiCatalogPage } from "@/components/wiki/types";
import { wikiHref, categoryHref, type WikiSpace } from "@/lib/wiki/navigation";
import type { TopicCard, TopicCategory } from "@/lib/wiki/topics";
import { categoryAccentVar } from "@/lib/wiki/style";
import { cn } from "@/lib/utils";

/**
 * Wiki 页面壳（docs/Wiki主界面重构方案.md §6.1）。
 *
 * 空间 Tab 吸顶 → 左栏常驻 / 中栏内容 / 右栏信息。
 * 首页、分类门户、主题文章共用这一层骨架；具体右栏与内容由调用方给。
 * <1280px 时左栏收进「浏览导航」折叠条，保留探索与分类入口。
 */
export function WikiShell({
  spaces,
  activeSpace,
  categories,
  activeCategory,
  view,
  commonPages,
  indexPages,
  pendingCount,
  unfiledCount,
  rail,
  children,
}: {
  spaces: WikiSpace[];
  activeSpace: string;
  categories: TopicCategory[];
  activeCategory?: string;
  view: "portal" | "all";
  commonPages: TopicCard[];
  indexPages: WikiCatalogPage[];
  pendingCount: number;
  unfiledCount: number;
  /** 信息栏；文章页不传，避免与编辑器右侧评论栏叠成两套右栏。 */
  rail?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <WikiSpaceTabs spaces={spaces} activeSpace={activeSpace} />
      <main className="mx-auto w-full max-w-[1440px] px-4 pb-12 pt-4 print:max-w-none print:px-0 print:pb-0">
        <div
          className={cn(
            "grid gap-6 print:block",
            rail
              ? "lg:grid-cols-[minmax(0,1fr)_288px] xl:grid-cols-[208px_minmax(0,1fr)_288px]"
              : "xl:grid-cols-[208px_minmax(0,1fr)]",
          )}
        >
          <WikiSidebar
            space={activeSpace}
            categories={categories}
            activeCategory={activeCategory}
            view={view}
            commonPages={commonPages}
            indexPages={indexPages}
            pendingCount={pendingCount}
            unfiledCount={unfiledCount}
          />

          <div className="min-w-0">
            <WikiMobileNav
              space={activeSpace}
              categories={categories}
              activeCategory={activeCategory}
              view={view}
              unfiledCount={unfiledCount}
            />
            {children}
          </div>

          {rail ? <div className="min-w-0">{rail}</div> : null}
        </div>
      </main>
    </>
  );
}

/** <1280px 的折叠导航：探索入口 + 分类 chips，不引入客户端抽屉。 */
function WikiMobileNav({
  space,
  categories,
  activeCategory,
  view,
  unfiledCount,
}: {
  space: string;
  categories: TopicCategory[];
  activeCategory?: string;
  view: "portal" | "all";
  unfiledCount: number;
}) {
  return (
    <details className="group mb-4 rounded-xl border border-foreground/10 bg-card/60 xl:hidden print:hidden">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs text-foreground [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-1.5">
          <Compass className="size-3.5 text-muted-foreground" aria-hidden />
          浏览导航
        </span>
        <span className="flex items-center gap-1.5 text-3xs text-muted-foreground">
          {categories.length > 0 ? `${categories.length} 个分类` : "暂无分类"}
          <ChevronDown className="size-3 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
        </span>
      </summary>
      <div className="space-y-2.5 border-t border-foreground/[0.08] px-3 py-2.5">
        <div className="flex flex-wrap gap-1.5">
          <MobileLink href={wikiHref({ space })} label="首页" active={!activeCategory && view === "portal"} />
          <MobileLink href={wikiHref({ space, view: "all" })} label="全部主题" active={!activeCategory && view === "all"} />
          <MobileLink href="/docs/all" label="全部文档" icon={<FileText className="size-3" />} />
          <MobileLink href="/docs/graph" label="图谱" icon={<Network className="size-3" />} />
          <MobileLink
            href={`${wikiHref({ space })}#wiki-unfiled`}
            label={unfiledCount > 0 ? `待整理 ${unfiledCount}` : "待整理"}
            icon={<Inbox className="size-3" />}
          />
        </div>
        {categories.length > 0 ? (
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
            <MobileCategory href={wikiHref({ space })} label="全部" count={undefined} active={!activeCategory} />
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
        ) : null}
      </div>
    </details>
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
