import Link from "next/link";
import { ArrowRight, Scale } from "lucide-react";

/**
 * 待裁决的文档内联入口（F2；2026-12-17 简化）：
 *   - 文档页提示条：当前文档自身有「待确认」/ 行内标记时提示，不打断阅读；
 *   - 不再有知识库首页提示带与全库计数入口（侧栏只留普通链接）。
 */

export function DocAdjudicationStrip({
  count,
  href,
}: {
  count: number;
  href: string;
}) {
  if (count <= 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-foreground/10 bg-card/60 px-3 py-2">
      <span className="flex min-w-0 items-center gap-2 text-2xs text-muted-foreground">
        <Scale className="size-3.5 shrink-0" aria-hidden />
        <span>
          本页有 {count} 条待确认需要裁决（只记录判断，不会自动改正文）
        </span>
      </span>
      <Link
        href={href}
        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-foreground/12 px-2 py-1 text-2xs text-foreground transition hover:border-brand/35"
      >
        去裁决
        <ArrowRight className="size-3" aria-hidden />
      </Link>
    </div>
  );
}
