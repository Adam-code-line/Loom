import Link from "next/link";
import { ChevronDown, Layers } from "lucide-react";

import { categoryAccentVar } from "@/lib/wiki/style";
import { wikiHref, type WikiSpace } from "@/lib/wiki/navigation";
import { cn } from "@/lib/utils";

/**
 * 知识空间选择器（替代顶部空间 Tab）。
 *
 * 空间是「筛选上下文」，不是一级导航：它出现在左栏顶部，与分类列表形成
 * 「空间 → 分类」的自然层级。用 `<details>` 做内联展开，不依赖客户端 JS，
 * 也不会被侧栏的 overflow 裁掉。
 *
 * 列表只含真实根目录空间；「全部主题」是固定首项（= 不筛空间），
 * 「未归类」不再作为空间出现。
 */
export function SpaceSwitcher({
  spaces,
  activeSpace,
  totalTopics,
}: {
  spaces: WikiSpace[];
  /** 当前空间 key；「全部 / 其他」或未知值都回落到「全部主题」。 */
  activeSpace: string;
  totalTopics: number;
}) {
  const active = spaces.find((space) => space.key === activeSpace);
  const label = active?.name ?? "全部主题";
  const count = active?.topicCount ?? totalTopics;

  return (
    <details className="group rounded-xl border border-foreground/10 bg-card/60">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-2 text-xs text-foreground [&::-webkit-details-marker]:hidden">
        <Layers className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
        <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">{count}</span>
        <ChevronDown
          className="size-3 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none"
          aria-hidden
        />
      </summary>
      <ul className="space-y-0.5 border-t border-foreground/[0.08] px-1.5 py-1.5">
        <li>
          <SpaceOption
            href={wikiHref({})}
            name="全部主题"
            count={totalTopics}
            active={!active}
          />
        </li>
        {spaces.map((space) => (
          <li key={space.key}>
            <SpaceOption
              href={wikiHref({ space: space.key })}
              name={space.name}
              count={space.topicCount}
              accent={categoryAccentVar(space.key)}
              active={space.key === activeSpace}
            />
          </li>
        ))}
      </ul>
    </details>
  );
}

function SpaceOption({
  href,
  name,
  count,
  accent,
  active,
}: {
  href: string;
  name: string;
  count: number;
  accent?: string;
  active: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition",
        active
          ? "bg-brand/10 font-medium text-foreground"
          : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
      )}
    >
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full"
        style={{ background: `hsl(var(${accent ?? "--brand"}))` }}
      />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="shrink-0 text-3xs tabular-nums opacity-60">{count}</span>
    </Link>
  );
}
