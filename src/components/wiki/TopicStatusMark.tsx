import type { TopicStatus } from "@/lib/wiki/topics";
import { cn } from "@/lib/utils";

const STATUS_LABEL: Record<TopicStatus, string> = {
  ok: "正常",
  partial: "部分完成",
  stale: "可能过期",
  broken: "引用失效",
  empty: "来源不足",
};

const STATUS_HINT: Record<TopicStatus, string> = {
  ok: "来源正常，主题页不旧于来源",
  partial: "标题或摘要标了「部分完成」",
  stale: "有来源文档的更新时间晚于主题页（启发式，不会自动重新整理）",
  broken: "sourceDocIds 里有已删除的文档",
  empty: "有效来源不足 2 篇",
};

/** 状态点：正常只显示绿点，异常仍靠 tooltip/aria-label 说明，不只靠颜色。 */
const STATUS_DOT: Record<TopicStatus, string> = {
  ok: "bg-primary",
  partial: "bg-brand",
  stale: "bg-muted-foreground",
  broken: "bg-destructive",
  empty: "border border-muted-foreground/60 bg-transparent",
};

export function StatusDot({ status, className }: { status: TopicStatus; className?: string }) {
  return (
    <span
      role="img"
      aria-label={STATUS_LABEL[status]}
      title={STATUS_HINT[status]}
      className={cn("inline-block size-1.5 shrink-0 rounded-full", STATUS_DOT[status], className)}
    />
  );
}

const STATUS_CHIP: Record<TopicStatus, string> = {
  ok: "",
  partial: "border-brand/30 bg-brand/5 text-brand",
  stale: "border-foreground/15 bg-secondary/60 text-foreground/70",
  broken: "border-destructive/30 bg-destructive/5 text-destructive",
  empty: "border-foreground/15 bg-secondary/60 text-muted-foreground",
};

export function StatusChip({ status }: { status: TopicStatus }) {
  if (status === "ok") return null;
  return (
    <span
      title={STATUS_HINT[status]}
      className={cn("rounded border px-1 py-0.5 text-3xs", STATUS_CHIP[status])}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}
