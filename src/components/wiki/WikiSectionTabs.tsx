import Link from "next/link";

import { SectionMark } from "@/components/wiki/SectionMark";
import { wikiHref, type WikiSection } from "@/lib/wiki/navigation";
import { cn } from "@/lib/utils";

/**
 * 分区 Tab 条（索引即分区方案 D1 / §5.1，宽屏形态）。
 *
 * 它是「分区门户内容抬头」的一部分：≥1280px 唯一的分区控件，
 * 窄屏由左栏的 `SectionSwitcher` 下拉承担。没有根索引时整体不渲染，
 * 退回现有首页形态。链接切区即回门户视图，不携带分类/状态筛选。
 */
export function WikiSectionTabs({
  sections,
  activeKey,
}: {
  sections: WikiSection[];
  activeKey: string;
}) {
  if (sections.length <= 1) return null;

  return (
    <nav
      aria-label="知识分区"
      className="hidden overflow-x-auto border-b border-foreground/10 scrollbar-hidden print:hidden xl:block"
    >
      <ul className="flex min-w-max items-stretch gap-0.5">
        {sections.map((section) => {
          const active = section.key === activeKey;
          return (
            <li key={section.key}>
              <Link
                href={wikiHref({ section: section.key })}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative -mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs transition",
                  active
                    ? "border-brand font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                <SectionMark
                  sectionKey={section.key}
                  title={section.title}
                  className="size-4"
                />
                <span className="truncate">{section.title}</span>
                <span className="text-3xs tabular-nums opacity-60">{section.topicCount}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
