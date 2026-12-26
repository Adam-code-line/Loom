import Link from "next/link";
import { BookOpen, ChevronDown, Clock, FileText } from "lucide-react";

import { CategoryMark } from "@/components/wiki/CategoryMark";
import { StatusDot } from "@/components/wiki/TopicStatusMark";
import { formatRelativeTime } from "@/lib/format";
import type { WikiRecentUpdate } from "@/lib/wiki/navigation";
import type { TopicStatus } from "@/lib/wiki/topics";
import type { WikiUpdateEntry } from "@/lib/wiki/updates-pure";
import { updateEntryHref } from "@/lib/wiki/updates-pure";

/**
 * 知识回流（F1）的更新条目展示件：右栏行、统一更新面板（索引提示 / 主题行 /
 * 文档级折叠行）、更新页完整行。纯展示，数据全部由 RSC 从更新流读模型传入。
 */

/** 「自你上次来」之后的新条目标记（统一更新面板内使用）。 */
export function WikiNewBadge() {
  return (
    <span
      data-wiki-new="true"
      className="shrink-0 rounded bg-brand/10 px-1 text-3xs font-medium text-brand"
    >
      新
    </span>
  );
}

/** 更新条目的目标地址；已删除 / 不可见的文档返回 null（不渲染死链）。 */
export function updateHref(
  update: Pick<WikiRecentUpdate, "id" | "documentId" | "available">,
): string | null {
  if (update.available === false) return null;
  return `/docs/${update.documentId ?? update.id}`;
}

/** 条目要点文案：更新流行「类型 · 要点」，旧 updatedAt 降级行回落分类名。 */
export function updateMeta(update: WikiRecentUpdate): string {
  if (update.kindLabel) {
    return [update.kindLabel, update.summary].filter(Boolean).join(" · ");
  }
  return update.categoryName;
}

/** 右栏紧凑行（WikiRail / WikiCategoryRail 共用）。 */
export function RailUpdateRow({ update }: { update: WikiRecentUpdate }) {
  const href = updateHref(update);
  const metaText = updateMeta(update);
  const meta = `${metaText}${metaText ? " · " : ""}${formatRelativeTime(update.updatedAt)}`;
  const content = (
    <>
      <span className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-xs text-foreground transition group-hover:text-brand">
          {update.title}
        </span>
        {update.status ? <StatusDot status={update.status} /> : null}
      </span>
      <span className="mt-0.5 block truncate text-3xs text-muted-foreground" title={meta}>
        {meta}
      </span>
    </>
  );
  return href ? (
    <Link href={href} className="group block min-w-0">
      {content}
    </Link>
  ) : (
    <span className="block min-w-0">{content}</span>
  );
}

/** 紧凑更新行（统一更新面板的索引提示展开项 / 文档折叠 / 更新页共用），按层级给图标。 */
export function CompactUpdateRow({
  entry,
  isNew = false,
}: {
  entry: WikiUpdateEntry;
  isNew?: boolean;
}) {
  const href = updateEntryHref(entry);
  const meta = [
    entry.kindLabel,
    entry.summary,
    entry.topicTitle ? `《${entry.topicTitle}》` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const mark =
    entry.level === "index" ? (
      <BookOpen className="size-3 shrink-0 text-muted-foreground" aria-hidden />
    ) : entry.level === "topic" ? (
      <CategoryMark
        categoryKey={entry.categoryKey ?? ""}
        categoryName={entry.categoryName ?? ""}
        className="size-5 rounded"
        iconClassName="size-3"
      />
    ) : (
      <FileText className="size-3 shrink-0 text-muted-foreground" aria-hidden />
    );
  const content = (
    <>
      {mark}
      <span className="min-w-0 flex-1 truncate text-2xs text-foreground transition group-hover:text-brand">
        {entry.title}
      </span>
      {isNew ? <WikiNewBadge /> : null}
      <span
        className="hidden shrink-0 truncate text-3xs text-muted-foreground sm:inline"
        title={meta}
      >
        {meta}
      </span>
      <span className="shrink-0 text-3xs text-muted-foreground">
        {formatRelativeTime(entry.createdAt)}
      </span>
    </>
  );
  return href ? (
    <Link
      href={href}
      className="group flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 transition hover:bg-secondary/40"
    >
      {content}
    </Link>
  ) : (
    <div className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1">{content}</div>
  );
}

/** 统一更新面板的索引级分组：1 条单行、多条可折叠；默认展开前不占版面。 */
export function WikiIndexUpdateHint({
  entries,
  total,
  truncated = false,
  newIds,
}: {
  entries: WikiUpdateEntry[];
  total: number;
  truncated?: boolean;
  newIds?: ReadonlySet<string>;
}) {
  if (entries.length === 0) return null;
  const count = `${total}${truncated ? "+" : ""}`;
  const describe = (entry: WikiUpdateEntry) =>
    `${entry.kindLabel}${entry.summary ? ` · ${entry.summary}` : ""}`;
  const isNew = (entry: WikiUpdateEntry) => newIds?.has(entry.id) ?? false;

  if (entries.length === 1) {
    const entry = entries[0];
    const href = updateEntryHref(entry);
    const text = `索引有变动：${entry.title} · ${describe(entry)}`;
    const content = (
      <>
        <BookOpen className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate" title={text}>
          {text}
        </span>
        {isNew(entry) ? <WikiNewBadge /> : null}
        <span className="shrink-0 text-3xs">{formatRelativeTime(entry.createdAt)}</span>
      </>
    );
    return href ? (
      <Link
        href={href}
        className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1.5 text-2xs text-muted-foreground transition hover:bg-secondary/40 hover:text-foreground"
      >
        {content}
      </Link>
    ) : (
      <p className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1.5 text-2xs text-muted-foreground">
        {content}
      </p>
    );
  }

  const first = entries[0];
  return (
    <details className="group details-fold">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-1.5 py-1.5 text-2xs text-muted-foreground transition hover:bg-secondary/40">
        <BookOpen className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          索引有变动 {count} 项：{first.title} · {describe(first)}
        </span>
        {entries.some(isNew) ? <WikiNewBadge /> : null}
        <ChevronDown
          className="size-3.5 shrink-0 transition-transform duration-base ease-weave group-open:rotate-180 motion-reduce:transition-none"
          aria-hidden
        />
      </summary>
      <ul className="space-y-0.5 border-t border-foreground/10 py-1">
        {entries.map((entry) => (
          <li key={entry.id}>
            <CompactUpdateRow entry={entry} isNew={isNew(entry)} />
          </li>
        ))}
      </ul>
    </details>
  );
}

/** 更新页（/docs/wiki/updates）的完整更新行：层级标识 + 类型徽标 + 要点 + 主题上下文。 */
export function WikiUpdateEntryRow({
  entry,
  status,
}: {
  entry: WikiUpdateEntry;
  status?: TopicStatus;
}) {
  const href = updateEntryHref(entry);
  const secondary = [
    entry.level === "doc" && entry.topicTitle ? `主题《${entry.topicTitle}》` : null,
    entry.summary,
    entry.level !== "doc" ? entry.categoryName : null,
    entry.level === "doc" && entry.sourceStale ? "所属主题可能过期" : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
  const mark =
    entry.level === "index" ? (
      <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-secondary/60 text-muted-foreground">
        <BookOpen className="size-3.5" aria-hidden />
      </span>
    ) : entry.level === "doc" ? (
      <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-secondary/60 text-muted-foreground">
        <FileText className="size-3.5" aria-hidden />
      </span>
    ) : (
      <CategoryMark
        categoryKey={entry.categoryKey ?? ""}
        categoryName={entry.categoryName ?? ""}
        className="size-6 rounded"
      />
    );
  const content = (
    <>
      {mark}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate text-xs font-medium text-foreground transition group-hover:text-brand">
            {entry.title}
          </span>
          <span className="shrink-0 rounded-md border border-foreground/10 bg-secondary/40 px-1 py-0.5 text-3xs text-muted-foreground">
            {entry.kindLabel}
          </span>
        </span>
        {secondary ? (
          <span className="mt-0.5 block truncate text-3xs text-muted-foreground" title={secondary}>
            {secondary}
          </span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-1 text-3xs text-muted-foreground">
        <Clock className="size-3" aria-hidden />
        {formatRelativeTime(entry.createdAt)}
      </span>
      {status ? <StatusDot status={status} /> : null}
    </>
  );
  return href ? (
    <Link
      href={href}
      className="group flex min-w-0 items-center gap-2 rounded-lg px-2 py-2 transition hover:bg-secondary/40"
    >
      {content}
    </Link>
  ) : (
    <div className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-2">{content}</div>
  );
}
