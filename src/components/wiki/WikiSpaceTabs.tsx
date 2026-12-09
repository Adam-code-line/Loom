import Link from "next/link";

import { categoryAccentVar } from "@/lib/wiki/style";
import { wikiHref, type WikiSpace } from "@/lib/wiki/navigation";
import { cn } from "@/lib/utils";

/**
 * 顶部知识空间 Tab（docs/Wiki主界面重构方案.md §6.2）。
 *
 * 空间 = 有已发布主题的根目录 + 「全部」+「其他」，不新增实体。
 * 纯链接、可分享；横向滚动不换行。吸顶在 AppHeader（56px）之下。
 */
export function WikiSpaceTabs({
  spaces,
  activeSpace,
}: {
  spaces: WikiSpace[];
  activeSpace: string;
}) {
  return (
    <div className="sticky top-14 z-20 border-b border-foreground/[0.08] bg-background/85 backdrop-blur print:hidden">
      <nav
        aria-label="知识空间"
        className="mx-auto flex h-12 w-full max-w-[1440px] items-stretch gap-1 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {spaces.map((space) => {
          const active = space.key === activeSpace;
          const accent = space.key.startsWith("folder:") ? categoryAccentVar(space.key) : "--brand";
          return (
            <Link
              key={space.key}
              href={wikiHref({ space: space.key })}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex shrink-0 items-center gap-1.5 px-2.5 text-xs transition",
                active
                  ? "font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="whitespace-nowrap">{space.name}</span>
              <span className="rounded bg-secondary px-1 text-3xs tabular-nums text-muted-foreground">
                {space.topicCount}
              </span>
              {active ? (
                <span
                  aria-hidden
                  className="absolute inset-x-1.5 bottom-0 h-0.5 rounded-full"
                  style={{ background: `hsl(var(${accent}))` }}
                />
              ) : null}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
