import Link from "next/link";

import { cn } from "@/lib/utils";

export type DocsViewKey = "wiki" | "all" | "graph";

/**
 * 文档区视图切换（docs/Wiki主界面重构方案.md §5.2）。
 *
 * Wiki 是主界面，`/docs` 已重定向过去；这里只服务二级页：
 * 全部文档 `/docs/all` 与图谱 `/docs/graph`。
 * Wiki 带主题数角标，让"库里有几块知识"在列表页就能看见。
 */
export function DocsViewTabs({
  active,
  topicCount,
}: {
  active: DocsViewKey;
  topicCount?: number;
}) {
  const items = [
    {
      key: "wiki",
      href: "/docs/wiki",
      label: "知识库",
      badge: topicCount && topicCount > 0 ? topicCount : undefined,
    },
    { key: "all", href: "/docs/all", label: "全部文档" },
    { key: "graph", href: "/docs/graph", label: "图谱" },
  ] as const;

  return (
    <nav
      aria-label="文档区视图"
      className="inline-flex items-center gap-1 rounded-xl border border-foreground/10 bg-card/60 p-1 text-xs shadow-panel print:hidden"
    >
      {items.map((item) => {
        const current = active === item.key;
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={current ? "page" : undefined}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition",
              current
                ? "bg-foreground text-background"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
            {"badge" in item && item.badge ? (
              <span
                className={cn(
                  "rounded px-1 text-3xs tabular-nums",
                  current ? "bg-background/20" : "bg-secondary text-muted-foreground",
                )}
              >
                {item.badge}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
