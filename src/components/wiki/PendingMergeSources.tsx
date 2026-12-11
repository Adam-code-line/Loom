import Link from "next/link";
import { ArrowDownToLine, FileText } from "lucide-react";

import { formatRelativeTime } from "@/lib/format";
import type { PendingMergeDoc } from "@/lib/wiki/load";

import { CompileTopicButton } from "./CompileTopicButton";

/**
 * 主题页「待并入文档」区块：列出与本主题标签相关、但还没被声明为来源的文档，
 * 并给一个「并入」按钮（下发 wiki_compile → 产出 propose_edit 提案，签收后并入）。
 *
 * 与「来源文档」区上下呼应：上面是已并入的，这里是等着并入的——主流程闭环。
 * 空结果不渲染（RSC 调用方负责只在非空时挂载）。
 *
 * `tag` 是主题的主标签（topic.tags[0]），用作编译 scope 与去重键；
 * `inFlight` 由服务端传入，同 tag 有在途任务时按钮显示「处理中…」。
 */
export function PendingMergeSources({
  docs,
  tag,
  inFlight,
}: {
  docs: PendingMergeDoc[];
  tag: string;
  inFlight: boolean;
}) {
  return (
    <section
      id="pending-merge"
      className="mt-10 scroll-mt-24 rounded-2xl border border-brand/20 bg-brand/[0.03] p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-1.5 text-xs font-medium text-brand">
            <ArrowDownToLine className="size-3.5" />
            待并入文档 · {docs.length}
          </h2>
          <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            这些文档与本主题标签相关，但还没声明为来源。并入后会进入下方「来源文档」，
            来源数与知识树同步更新。
          </p>
        </div>
        <CompileTopicButton tag={tag} intent="merge" inFlight={inFlight} />
      </div>
      <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">
        {docs.map((row) => (
          <li key={row.id} className="min-w-0">
            <Link
              href={`/docs/${row.id}`}
              className="group flex items-start justify-between gap-3 rounded-lg border border-foreground/[0.08] bg-card/60 px-2.5 py-2 transition hover:border-brand/30 hover:bg-secondary/40"
            >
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
              <span className="shrink-0 text-3xs text-muted-foreground">
                {formatRelativeTime(row.updatedAt)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
