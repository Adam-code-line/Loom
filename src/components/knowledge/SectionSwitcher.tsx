import Link from "next/link";
import { ChevronDown, Layers } from "lucide-react";

import { SectionMark } from "@/components/wiki/SectionMark";
import { wikiHref, type WikiSection } from "@/lib/wiki/navigation";
import { cn } from "@/lib/utils";

/**
 * 分区选择器（索引即分区方案 D1，窄屏形态）。
 *
 * 宽屏由内容区抬头的 `WikiSectionTabs` 承担切换；<1280px 左栏收进折叠导航，
 * 这里用 `<details>` 做内联下拉——不依赖客户端 JS，也不会被侧栏 overflow 裁掉。
 * 同一份分区列表只有一种形态可见，不出现第二套导航。
 */
export function SectionSwitcher({
  sections,
  activeKey,
}: {
  sections: WikiSection[];
  activeKey: string;
}) {
  if (sections.length <= 1) return null;
  const active = sections.find((section) => section.key === activeKey) ?? sections[0];

  return (
    <details className="group rounded-xl border border-foreground/10 bg-card/60">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-2 text-xs text-foreground [&::-webkit-details-marker]:hidden">
        <Layers className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium">{active.title}</span>
        <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
          {active.topicCount}
        </span>
        <ChevronDown
          className="size-3 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none"
          aria-hidden
        />
      </summary>
      <ul className="space-y-0.5 border-t border-foreground/[0.08] px-1.5 py-1.5">
        {sections.map((section) => {
          const activeItem = section.key === active.key;
          return (
            <li key={section.key}>
              <Link
                href={wikiHref({ section: section.key })}
                aria-current={activeItem ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition",
                  activeItem
                    ? "bg-brand/10 font-medium text-foreground"
                    : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                )}
              >
                <SectionMark
                  sectionKey={section.key}
                  title={section.title}
                  className="size-4"
                />
                <span className="min-w-0 flex-1 truncate">{section.title}</span>
                <span className="shrink-0 text-3xs tabular-nums opacity-60">
                  {section.topicCount}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
