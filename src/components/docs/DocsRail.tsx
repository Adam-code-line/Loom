import Link from "next/link";
import { MessageSquarePlus, Network, Sparkles } from "lucide-react";

import { WikiClipButton } from "@/components/wiki/WikiClip";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { formatRelativeTime } from "@/lib/format";

/**
 * 文档列表右栏（方案 §3.2）：库状态 / 最近主题 / 快捷入口。
 * ≥1280px 常驻 sticky；更窄时由页面里的单行状态条接管。
 */
export function DocsRail({
  totalDocs,
  draftCount,
  topicCount,
  recentTopics,
}: {
  totalDocs: number;
  draftCount: number;
  topicCount: number;
  recentTopics: Array<{ id: string; title: string; updatedAt: number }>;
}) {
  return (
    <aside className="hidden xl:block print:hidden">
      <div className="sticky top-24 space-y-4">
        <section className="rounded-xl border border-foreground/10 bg-card/70 p-3.5 shadow-panel">
          <h2 className="text-2xs font-medium text-foreground">库状态</h2>
          <p className="mt-2 text-2xs leading-relaxed text-muted-foreground">
            <span className="text-foreground">{totalDocs} 篇文档</span>
            <span aria-hidden> · </span>
            {topicCount} 个主题
            {draftCount > 0 ? (
              <>
                <span aria-hidden> · </span>
                {draftCount} 份草稿
              </>
            ) : null}
          </p>
          <Link
            href="/docs/wiki"
            className="mt-2 inline-flex text-2xs text-muted-foreground transition hover:text-foreground"
          >
            打开 Wiki 首页 →
          </Link>
        </section>

        {recentTopics.length > 0 ? (
          <section className="rounded-xl border border-foreground/10 bg-card/70 p-3.5 shadow-panel">
            <h2 className="flex items-center gap-1.5 text-2xs font-medium text-foreground">
              <Sparkles className="size-3.5 text-brand" aria-hidden />
              最近主题
            </h2>
            <ol className="mt-2 space-y-1.5">
              {recentTopics.map((topic) => (
                <li key={topic.id}>
                  <Link
                    href={`/docs/${topic.id}`}
                    className="group block min-w-0 rounded-md px-1 py-1 transition hover:bg-secondary/50"
                  >
                    <span className="block truncate text-xs text-foreground transition group-hover:text-brand">
                      {topic.title}
                    </span>
                    <span className="mt-0.5 block text-3xs text-muted-foreground">
                      {formatRelativeTime(topic.updatedAt)}
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        <section className="rounded-xl border border-foreground/10 bg-card/70 p-3.5 shadow-panel">
          <h2 className="text-2xs font-medium text-foreground">快捷入口</h2>
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            <Link href="/c/new" className={TOOL_CLASS}>
              <MessageSquarePlus className="size-3.5" aria-hidden />
              新对话
            </Link>
            <Link href="/docs/graph" className={TOOL_CLASS}>
              <Network className="size-3.5" aria-hidden />
              图谱
            </Link>
            <WikiImportButton className="w-full justify-center px-2 py-2 text-2xs" />
            <WikiClipButton className="w-full justify-center px-2 py-2 text-2xs" />
          </div>
        </section>
      </div>
    </aside>
  );
}

const TOOL_CLASS =
  "flex items-center justify-center gap-1.5 rounded-lg border border-foreground/10 bg-card px-2 py-2 text-2xs text-foreground transition hover:border-brand/40 hover:text-brand";
