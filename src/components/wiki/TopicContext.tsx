import Link from "next/link";
import { FileText, Layers } from "lucide-react";

import { prisma } from "@/lib/db";
import { docVisibleWhere, type Visibility } from "@/lib/documents/access";
import { TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { formatRelativeTime } from "@/lib/format";
import { parseStringList } from "@/lib/wiki/topics";

import { AutoMergeUndoButton } from "./AutoMergeUndoButton";

/**
 * 主题与文档的双向深链（主题视图与分层知识图谱方案 §六 P2）。
 *
 *   - `TopicSources`：主题页底部的「来源文档」区——每条结论都应能追溯到它们；
 *   - `DocTopics`：普通文档顶部的「所属主题」chips——从证据回到浓缩结论。
 *
 * 两个组件都是 RSC 内联直查，读路径统一过可见性闸；空结果静默收起。
 */

export async function TopicSources({
  docId,
  sourceDocIds,
  autoSourceDocIds,
  viewer,
  canUndo,
}: {
  docId: string;
  sourceDocIds: string;
  autoSourceDocIds: string;
  viewer: Visibility;
  canUndo: boolean;
}) {
  const declared = parseStringList(sourceDocIds);
  const ids = [...new Set(declared)].filter((id) => id !== docId);
  if (ids.length === 0) return null;
  const autoIds = new Set(parseStringList(autoSourceDocIds).filter(Boolean));

  const rows = await prisma.document.findMany({
    where: { AND: [{ id: { in: ids } }, docVisibleWhere(viewer)] },
    select: { id: true, title: true, summary: true, updatedAt: true },
    take: 50,
  });
  if (rows.length === 0) return null;

  const byId = new Map(rows.map((row) => [row.id, row]));
  const ordered = ids
    .map((id) => byId.get(id))
    .filter((row): row is (typeof rows)[number] => Boolean(row));

  return (
    <section className="mt-10 rounded-2xl border border-foreground/10 bg-card p-4">
      <h2 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Layers className="size-3.5" />
        来源文档 · {ordered.length}
      </h2>
      <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
        主题页的每条结论都应能追溯到这些文档；点开是详细层。
      </p>
      <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">
        {ordered.map((row) => (
          <li
            key={row.id}
            className="group relative rounded-lg border border-foreground/[0.08] px-2.5 py-2 transition hover:border-brand/30 hover:bg-secondary/40"
          >
            <Link
              href={`/docs/${row.id}`}
              aria-label={`打开 ${row.title}`}
              className="absolute inset-0 rounded-lg"
            />
            <span className="flex items-start justify-between gap-3">
              <span className="flex min-w-0 items-start gap-2">
                <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0">
                  <span className="block truncate text-xs font-medium text-foreground transition group-hover:text-brand">
                    {row.title}
                  </span>
                  {row.summary ? (
                    <span className="mt-0.5 block truncate text-2xs text-muted-foreground">
                      {row.summary}
                    </span>
                  ) : null}
                </span>
              </span>
              <span className="relative z-10 flex shrink-0 items-center gap-2">
                {autoIds.has(row.id) ? (
                  <span
                    className="rounded border border-brand/30 bg-brand/5 px-1 py-px text-3xs text-brand"
                    title="标签唯一命中主题后自动补入的来源"
                  >
                    自动并入
                  </span>
                ) : null}
                {autoIds.has(row.id) && canUndo ? (
                  <AutoMergeUndoButton topicId={docId} sourceDocId={row.id} />
                ) : null}
                <span className="text-3xs text-muted-foreground">
                  {formatRelativeTime(row.updatedAt.getTime())}
                </span>
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export async function DocTopics({
  docId,
  viewer,
}: {
  docId: string;
  viewer: Visibility;
}) {
  const rows = await prisma.document.findMany({
    where: {
      AND: [
        docVisibleWhere(viewer),
        {
          docKind: TOPIC_DOC_KIND,
          inbox: false,
          // sourceDocIds 是 JSON 字符串数组，带引号匹配避免 id 前缀误命中。
          sourceDocIds: { contains: `"${docId}"` },
        },
      ],
    },
    orderBy: { updatedAt: "desc" },
    take: 5,
    select: { id: true, title: true },
  });
  if (rows.length === 0) return null;

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
      <span>所属主题</span>
      {rows.map((row) => (
        <Link
          key={row.id}
          href={`/docs/${row.id}`}
          className="rounded border border-brand/30 bg-brand/5 px-1.5 py-0.5 text-brand transition hover:bg-brand/10"
        >
          {row.title}
        </Link>
      ))}
    </div>
  );
}
