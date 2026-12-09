"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BookOpen, FileText, Network } from "lucide-react";

import { cn } from "@/lib/utils";

type Lens = "browse" | "docs" | "graph";

const LENSES: Array<{ key: Lens; href: string; label: string; icon: typeof BookOpen }> = [
  { key: "browse", href: "/docs/wiki", label: "知识库", icon: BookOpen },
  { key: "docs", href: "/docs/all", label: "全部文档", icon: FileText },
  { key: "graph", href: "/docs/graph", label: "图谱", icon: Network },
];

/**
 * 知识区镜头切换（浏览 / 列表 / 关系）。
 *
 * 同一套控件出现在知识区所有页面的顶栏，切换的是「同一知识区的不同镜头」，
 * 不是三个独立模块。阅读页（`/docs/[id]`）不强行归入某一镜头——没有高亮，
 * 但入口仍常驻。
 */
export function KnowledgeLensSwitch() {
  const pathname = usePathname();
  const active: Lens | null = pathname.startsWith("/docs/graph")
    ? "graph"
    : pathname === "/docs/all"
      ? "docs"
      : pathname.startsWith("/docs/wiki")
        ? "browse"
        : null;

  return (
    <nav
      aria-label="知识区视图"
      className="hidden items-center gap-0.5 rounded-lg border border-foreground/10 bg-card/70 p-0.5 md:inline-flex"
    >
      {LENSES.map((lens) => {
        const Icon = lens.icon;
        const isActive = lens.key === active;
        return (
          <Link
            key={lens.key}
            href={lens.href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-2xs transition",
              isActive
                ? "bg-foreground/[0.06] font-medium text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3" aria-hidden />
            <span className="hidden sm:inline">{lens.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
