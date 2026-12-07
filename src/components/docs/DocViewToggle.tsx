import Link from "next/link";
import { LayoutGrid, List } from "lucide-react";

import { cn } from "@/lib/utils";

/** 文档列表的「网格 / 列表」切换（URL 参数 `view`，可分享可后退）。 */
export function DocViewToggle({
  view,
  gridHref,
  listHref,
}: {
  view: "grid" | "list";
  gridHref: string;
  listHref: string;
}) {
  const items = [
    { key: "grid" as const, href: gridHref, label: "网格", Icon: LayoutGrid },
    { key: "list" as const, href: listHref, label: "列表", Icon: List },
  ];
  return (
    <div
      role="group"
      aria-label="文档显示方式"
      className="inline-flex items-center gap-0.5 rounded-lg border border-foreground/10 bg-card p-0.5 print:hidden"
    >
      {items.map(({ key, href, label, Icon }) => {
        const current = view === key;
        return (
          <Link
            key={key}
            href={href}
            aria-current={current ? "true" : undefined}
            className={cn(
              "inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs transition",
              current
                ? "bg-foreground text-background"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3" aria-hidden />
            {label}
          </Link>
        );
      })}
    </div>
  );
}
