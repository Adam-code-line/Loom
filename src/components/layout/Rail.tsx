"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  FileText,
  ListTodo,
  Network,
  Puzzle,
  Search,
  Settings,
  SquarePen,
  Sun,
} from "lucide-react";

import { HeaderUserArea } from "@/components/auth/HeaderUserArea";
import { LogoMark } from "@/components/brand/Logo";
import { cn } from "@/lib/utils";

/**
 * 左轨导航（P4 织机壳）：全站统一的一列"机架"。导航自上而下
 * 对话 / 文档 / 图谱 / 任务台 / 扩展，底部固定 设置 + 用户区。
 *
 * 激活态 = 左缘一根丝线色竖线 + 卡片底（梭子轨迹的静态形态）；
 * 图标线条画风与全站一致，不添第二套视觉语言。
 * `expanded` 只在移动端抽屉里用（左轨窄条放不下文字）。
 */

const RAIL_ITEMS = [
  {
    href: "/today",
    label: "今天",
    icon: Sun,
    active: (p: string) => p === "/today",
  },
  {
    href: "/c/new",
    label: "对话",
    icon: SquarePen,
    active: (p: string) => p === "/c/new" || p.startsWith("/c/"),
  },
  {
    href: "/docs",
    label: "文档",
    icon: FileText,
    active: (p: string) =>
      p === "/docs" || (p.startsWith("/docs/") && !p.startsWith("/docs/graph")),
  },
  {
    href: "/docs/graph",
    label: "图谱",
    icon: Network,
    active: (p: string) => p.startsWith("/docs/graph"),
  },
  {
    href: "/tasks",
    label: "任务台",
    icon: ListTodo,
    active: (p: string) => p.startsWith("/tasks"),
  },
  {
    href: "/settings/extensions",
    label: "扩展",
    icon: Puzzle,
    active: (p: string) => p.startsWith("/settings/extensions"),
  },
] as const;

export function Rail({
  expanded = false,
  onNavigate,
  onOpenCommand,
}: {
  expanded?: boolean;
  onNavigate?: () => void;
  /** 打开命令面板（P7 收尾：⌘K 的鼠标入口）。 */
  onOpenCommand?: () => void;
}) {
  const pathname = usePathname() ?? "";

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 机头：Logo 是回首页的入口。 */}
      <Link
        href="/"
        title="Loom 首页"
        onClick={onNavigate}
        className={cn(
          "flex items-center gap-2 px-2 pb-2 pt-3",
          expanded ? "px-4" : "justify-center",
        )}
      >
        <LogoMark size={22} />
        {expanded ? (
          <span className="text-xs font-medium tracking-[0.25em] text-muted-foreground">
            LOOM
          </span>
        ) : null}
      </Link>

      <nav className={cn("flex-1 space-y-0.5 overflow-y-auto px-2 pt-1", expanded && "px-3")}>
        {RAIL_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = item.active(pathname);
          return (
            <Link
              key={item.href}
              href={item.href}
              title={item.label}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex items-center rounded-lg text-muted-foreground transition",
                expanded
                  ? "gap-2.5 px-2.5 py-2 text-xs"
                  : "justify-center py-2.5",
                active
                  ? "bg-card text-foreground shadow-panel"
                  : "hover:bg-card/70 hover:text-foreground",
              )}
            >
              {/* 激活态：左缘丝线（梭口标记）。 */}
              {active ? (
                <span
                  aria-hidden
                  className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-thread"
                />
              ) : null}
              <Icon className="size-4 shrink-0" />
              {expanded ? <span className="truncate">{item.label}</span> : null}
            </Link>
          );
        })}
      </nav>

      {/* 机尾：命令面板 + 设置 + 用户区（含明暗切换 / 账号菜单，登录态自适应）。 */}
      <div
        className={cn(
          "mt-auto border-t border-foreground/[0.08] p-2",
          expanded ? "flex items-center justify-between gap-2 px-3" : "flex flex-col items-center gap-1",
        )}
      >
        <button
          type="button"
          title="命令面板（⌘K）"
          aria-label="打开命令面板"
          onClick={onOpenCommand}
          className={cn(
            "inline-flex items-center rounded-lg text-muted-foreground transition hover:bg-card/70 hover:text-foreground",
            expanded ? "gap-2.5 px-2.5 py-2 text-xs" : "justify-center p-2",
          )}
        >
          <Search className="size-4 shrink-0" />
          {expanded ? <span>搜索</span> : null}
        </button>
        <Link
          href="/settings"
          title="设置"
          onClick={onNavigate}
          aria-current={pathname.startsWith("/settings") && !pathname.startsWith("/settings/extensions") ? "page" : undefined}
          className={cn(
            "inline-flex items-center rounded-lg text-muted-foreground transition hover:bg-card/70 hover:text-foreground",
            expanded ? "gap-2.5 px-2.5 py-2 text-xs" : "justify-center p-2",
            pathname.startsWith("/settings") && !pathname.startsWith("/settings/extensions")
              ? "bg-card text-foreground shadow-panel"
              : "",
          )}
        >
          <Settings className="size-4 shrink-0" />
          {expanded ? <span>设置</span> : null}
        </Link>
        <HeaderUserArea />
      </div>
    </div>
  );
}
