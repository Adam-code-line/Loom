import Link from "next/link";
import { ArrowDownToLine, FileText, Loader2, Sparkles } from "lucide-react";

import { formatRelativeTime } from "@/lib/format";
import type { PendingMergeDoc } from "@/lib/wiki/load";

/**
 * 主题页「待并入文档」区块：列出与本主题标签相关、但还没被声明为来源的文档。
 *
 * **只读状态，不给操作按钮**：并入是自动的——文档转正 / 导入 / 改标签时
 * 由 L0 判定并入队，worker 防抖后生成 `wiki_compile` 任务，产物是待签收提案；
 * 真正的动作发生在任务台签收。用户在这里只需要知道「哪些还在路上」。
 *
 * 与「来源文档」区上下呼应：上面是已并入的，这里是等着并入的——主流程闭环。
 * 空结果不渲染（RSC 调用方负责只在非空时挂载）。
 */
export function PendingMergeSources({
  docs,
  inFlight,
}: {
  docs: PendingMergeDoc[];
  /** 该标签已有在途编译任务（含待签收）时为真：显示「正在整理」。 */
  inFlight: boolean;
}) {
  return (
    <section
      id="pending-merge"
      className="mt-10 scroll-mt-24 rounded-2xl border border-brand/20 bg-brand/[0.03] p-4"
    >
      <div className="flex items-start gap-2">
        <ArrowDownToLine className="mt-0.5 size-3.5 shrink-0 text-brand" />
        <div className="min-w-0">
          <h2 className="text-xs font-medium text-brand">待并入文档 · {docs.length}</h2>
          <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            这些文档与本主题标签相关，还没并入。Agent 会自动整理并生成待签收提案，
            签收后进入下方「来源文档」，来源数与知识树同步更新。
          </p>
          <p className="mt-1.5 flex items-center gap-1 text-2xs text-muted-foreground">
            {inFlight ? (
              <>
                <Loader2 className="size-3 animate-spin" />
                正在整理，完成后到
                <Link href="/today?view=all" className="text-brand hover:underline">
                  任务台
                </Link>
                签收
              </>
            ) : (
              <>
                <Sparkles className="size-3" />
                已进入自动整理队列，也可以在
                <Link href="/today?view=all" className="text-brand hover:underline">
                  任务台
                </Link>
                查看进度
              </>
            )}
          </p>
        </div>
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
