"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";

import { formatRelativeTime } from "@/lib/format";
import type { UnfiledDoc } from "@/lib/wiki/topics";
import { cn } from "@/lib/utils";

/**
 * 未归档折叠条（方案 §4.4）：默认只占一行，展开后 2 列最多 6 条。
 * 嵌入统一更新面板底栏（外框由面板提供），首行由 `first:` 自动去掉分隔线。
 *
 * 用 `grid-template-rows 0fr → 1fr` 做高度动画，不推倒整页布局；
 * 折叠内容加 `inert`，避免键盘 Tab 进入看不见的链接。
 */
export function UnfiledDisclosure({ docs, total }: { docs: UnfiledDoc[]; total: number }) {
  const [open, setOpen] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);

  // 旧链接 `#wiki-unfiled` 仍然要能定位：首次进入或 hash 变化时自动展开并滚动。
  useEffect(() => {
    const reveal = () => {
      if (window.location.hash !== "#wiki-unfiled") return;
      setOpen(true);
      // 等展开动画把高度撑开后再滚，避免滚动位置落在收起态。
      window.setTimeout(() => {
        sectionRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
      }, 60);
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, []);

  if (total <= 0) return null;

  const preview = docs.slice(0, 6);
  const recentTitles = preview
    .slice(0, 3)
    .map((doc) => doc.title)
    .join("、");

  return (
    <section
      id="wiki-unfiled"
      ref={sectionRef}
      className="scroll-mt-24 border-t border-foreground/10 first:border-t-0"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex min-w-0 items-center gap-2 text-left"
        >
          <span className="shrink-0 text-xs font-medium text-foreground">未归档 {total}</span>
          {!open && recentTitles ? (
            <span className="min-w-0 truncate text-3xs text-muted-foreground sm:max-w-md">
              最近：{recentTitles}
            </span>
          ) : null}
          <ChevronDown
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-base ease-weave motion-reduce:transition-none",
              open && "rotate-180",
            )}
            aria-hidden
          />
        </button>
        <Link
          href="/docs/all?coverage=unfiled"
          className="ml-auto shrink-0 text-2xs text-muted-foreground transition hover:text-foreground"
        >
          去全部文档 →
        </Link>
      </div>

      <div
        className={cn(
          "grid transition-[grid-template-rows] duration-base ease-weave motion-reduce:transition-none",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0 overflow-hidden" inert={!open}>
          <ul className="grid gap-1.5 px-4 pb-3 sm:grid-cols-2">
            {preview.map((doc) => (
              <li key={doc.id}>
                <Link
                  href={`/docs/${doc.id}`}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition hover:bg-secondary/50"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-foreground">{doc.title}</span>
                    {doc.summary ? (
                      <span className="mt-0.5 block truncate text-3xs text-muted-foreground">
                        {doc.summary}
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-3xs text-muted-foreground">
                    {formatRelativeTime(doc.updatedAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
