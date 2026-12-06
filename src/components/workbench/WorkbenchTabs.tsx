import Link from "next/link";

import { cn } from "@/lib/utils";

/**
 * 工作台双标签（B5）：今天 / 全部任务。
 *
 * 两页原本各自一个入口（/today 与 /tasks），内容大量重叠，用户还要在
 * 两个地方找"该处理什么"。合并后 /today 是唯一工作台，`?view=all` 切到
 * 全量任务与待处理；/tasks 只做重定向。
 */
export function WorkbenchTabs({ active }: { active: "today" | "all" }) {
  const items = [
    { key: "today", href: "/today", label: "今天" },
    { key: "all", href: "/today?view=all", label: "全部任务" },
  ] as const;

  return (
    <nav
      aria-label="工作台视图"
      className="inline-flex items-center gap-1 rounded-xl border border-foreground/10 bg-card/60 p-1 text-xs shadow-panel"
    >
      {items.map((item) => {
        const current = active === item.key;
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={current ? "page" : undefined}
            className={cn(
              "rounded-lg px-3 py-1.5 transition",
              current
                ? "bg-foreground text-background"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
