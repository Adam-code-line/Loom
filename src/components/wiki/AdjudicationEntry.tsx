import Link from "next/link";
import { ArrowRight, Scale } from "lucide-react";

/**
 * 待裁决的两个轻入口（F2）：
 *   - 知识库首页提示带：只在有未裁决条目时出现，一行、不挂红点；
 *   - 文档页提示条：当前文档自身有「待确认」/ 行内标记时提示，不打断阅读。
 */

export function AdjudicationHintBand({
  total,
  scanTruncated = false,
}: {
  total: number;
  scanTruncated?: boolean;
}) {
  if (total <= 0) return null;
  const countText = scanTruncated ? `至少 ${total}` : String(total);
  return (
    <Link
      href="/docs/wiki/adjudications"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-foreground/10 bg-card/60 px-4 py-3 transition hover:border-brand/35"
    >
      <span className="flex min-w-0 items-start gap-2.5">
        <Scale className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0">
          <span className="block text-xs font-medium text-foreground">
            待裁决 {countText} 条
          </span>
          <span className="mt-0.5 block text-2xs leading-relaxed text-muted-foreground">
            主题页「待确认」与体检发现的疑似矛盾汇总在这里，由你判断；不会自动改文档。
          </span>
        </span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
        去看看
        <ArrowRight className="size-3" aria-hidden />
      </span>
    </Link>
  );
}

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
          本页有 {count} 条待确认需要裁决（只显示在待裁决清单，不会自动改正文）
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
