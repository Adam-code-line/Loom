import Link from "next/link";
import { FileText, FolderTree } from "lucide-react";

import type {
  ReaderTreeIndexNode,
  ReaderTreeTopicNode,
} from "@/lib/documents/reader-tree";
import { WIKI_INDEX_LIMITS } from "@/lib/wiki/limits";

/**
 * 索引页「正文外目录」（docs/04-知识区与Wiki/Wiki统一索引树方案.md §八）。
 *
 * 只渲染统一树里当前索引的直接子节点：子索引与直属主题。
 * 不解析正文列表 / 双链，也不覆盖用户正文——正文怎么改，这块目录都不会变。
 * 直属主题超过展示上限时明确写「还有 N 个」，不把截断当总数。
 *
 * 空索引（尚无子节点）给一块空状态：说明索引是结构节点、正文可留空，
 * 并给 owner 一个真实入口去工作台接上主题——否则新建索引页只剩空白编辑器。
 */
export function WikiIndexChildren({
  node,
  isOwner = false,
}: {
  node: ReaderTreeIndexNode;
  /** 维护入口只对库主可见：工作台按 owner 自己的树取数，接收者点进去是另一个库。 */
  isOwner?: boolean;
}) {
  const childIndexes = node.children.filter(
    (child): child is ReaderTreeIndexNode => child.kind === "index",
  );
  const topics = node.children.filter(
    (child): child is ReaderTreeTopicNode => child.kind === "topic",
  );
  if (childIndexes.length === 0 && topics.length === 0) {
    return <WikiIndexEmptyState node={node} isOwner={isOwner} />;
  }

  const visibleTopics = topics.slice(0, WIKI_INDEX_LIMITS.navTopicsPerIndex);
  const headingId = `index-children-${node.id}`;

  return (
    <section
      aria-labelledby={headingId}
      className="mt-6 rounded-xl border border-foreground/10 bg-card/50 px-3.5 py-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={headingId} className="text-xs font-semibold tracking-tight text-foreground">
          本索引包含
        </h2>
        <div className="flex items-center gap-3">
          <span className="text-3xs text-muted-foreground">
            {childIndexes.length} 个子索引 · {topics.length} 个直属主题
          </span>
          {isOwner ? (
            <Link
              href={`/docs/wiki/structure?focus=${node.id}`}
              className="text-3xs text-muted-foreground transition hover:text-foreground"
            >
              维护目录 →
            </Link>
          ) : null}
        </div>
      </div>

      <nav aria-label="本索引目录" className="mt-2 space-y-2">
        {childIndexes.length > 0 ? (
          <ul className="flex flex-wrap gap-1.5">
            {childIndexes.map((child) => (
              <li key={child.id} className="max-w-full">
                <Link
                  href={`/docs/${child.id}`}
                  className="inline-flex max-w-full items-center gap-1 rounded-lg border border-foreground/10 bg-background/60 px-2 py-1 text-2xs text-muted-foreground transition hover:border-brand/35 hover:text-foreground"
                >
                  <FolderTree className="size-3 shrink-0 opacity-60" aria-hidden />
                  <span className="truncate">{child.title}</span>
                  <span className="shrink-0 tabular-nums opacity-60">{child.topicCount}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}

        {visibleTopics.length > 0 ? (
          <ul className="grid gap-0.5 md:grid-cols-2">
            {visibleTopics.map((topic) => (
              <li key={topic.id} className="min-w-0">
                <Link
                  href={`/docs/${topic.id}`}
                  className="flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1 text-2xs text-foreground transition hover:bg-secondary/50"
                >
                  <FileText className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{topic.title}</span>
                  <span className="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground">
                    {topic.sourceCount} 篇
                  </span>
                </Link>
              </li>
            ))}
            {topics.length > visibleTopics.length ? (
              <li className="px-1.5 py-1 text-3xs text-muted-foreground md:col-span-2">
                还有 {topics.length - visibleTopics.length} 个直属主题，可在左侧知识树里继续浏览
              </li>
            ) : null}
          </ul>
        ) : null}
      </nav>
    </section>
  );
}

/**
 * 空索引引导（P3 空状态与引导）。
 *
 * 不写假内容、不塞模板正文：索引页的目录由统一树渲染，正文本来就允许留空。
 * 这里只解释这件事，并给 owner 一个能真正完成操作的入口。
 */
function WikiIndexEmptyState({
  node,
  isOwner,
}: {
  node: ReaderTreeIndexNode;
  isOwner: boolean;
}) {
  return (
    <section className="mt-6 rounded-xl border border-dashed border-foreground/15 bg-card/40 px-3.5 py-4">
      <h2 className="text-xs font-semibold tracking-tight text-foreground">
        这个索引还没有子节点
      </h2>
      <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
        索引是结构节点：子索引与直属主题会自动列在这里，正文可以留空，只写你自己的补充说明。
      </p>
      {isOwner ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <Link
            href={`/docs/wiki/structure?focus=${node.id}`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/10 bg-card px-2 py-1.5 text-2xs text-foreground transition hover:border-brand/40 hover:text-brand"
          >
            <FolderTree className="size-3.5" aria-hidden />
            去目录工作台整理
          </Link>
          <span className="text-3xs text-muted-foreground">
            未归入的主题在左栏「未归入」里
          </span>
        </div>
      ) : null}
    </section>
  );
}
