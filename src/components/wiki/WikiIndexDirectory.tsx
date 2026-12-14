import Link from "next/link";
import { ArrowRight, FileText, FolderTree, Inbox } from "lucide-react";

import type { WikiIndexNav, WikiNavIndex, WikiNavTopic } from "@/lib/wiki/index-nav";
import { WIKI_INDEX_LIMITS } from "@/lib/wiki/limits";

/**
 * Wiki 首页「知识目录」门户卡（Wiki统一索引树方案 §八）。
 *
 * 主目录直接来自统一索引树：每张卡是一棵根索引，卡内列直属主题与子索引。
 * Folder / 标签仍保留为筛选入口，但不再决定这张卡里的父子结构。
 * 卡内主题有展示上限，超出部分通过索引页继续浏览，不把截断当总数。
 */
export function WikiIndexDirectory({ nav }: { nav: WikiIndexNav }) {
  if (nav.roots.length === 0 && nav.unplacedTopics.length === 0) return null;

  return (
    <section>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="flex items-baseline gap-2 text-sm font-semibold tracking-tight text-foreground">
          知识目录
          <span className="text-3xs font-normal text-muted-foreground">
            索引 → 主题 · 结构手动维护
          </span>
        </h2>
        <div className="flex shrink-0 items-center gap-3">
          <Link
            href="/docs/wiki/structure"
            className="text-2xs text-muted-foreground transition hover:text-foreground"
          >
            维护索引 →
          </Link>
          <Link
            href="/docs/graph"
            className="text-2xs text-muted-foreground transition hover:text-foreground"
          >
            图谱视角 →
          </Link>
        </div>
      </div>

      <div className="mt-2.5 grid gap-2.5 md:grid-cols-2 2xl:grid-cols-3">
        {nav.roots.map((root) => (
          <IndexCard key={root.id} node={root} />
        ))}
        {nav.unplacedTopics.length > 0 ? (
          <UnplacedCard topics={nav.unplacedTopics} />
        ) : null}
      </div>
    </section>
  );
}

function IndexCard({ node }: { node: WikiNavIndex }) {
  const childIndexes = node.children.filter(
    (child): child is WikiNavIndex => child.kind === "index",
  );
  const directTopics = node.children.filter(
    (child): child is WikiNavTopic => child.kind === "topic",
  );
  const visibleTopics = directTopics.slice(0, WIKI_INDEX_LIMITS.navTopicsPerIndex);

  return (
    <div className="flex flex-col rounded-xl border border-foreground/10 bg-card/70 p-3.5 shadow-panel">
      <Link href={`/docs/${node.id}`} className="group flex items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-brand/20 bg-brand/[0.06] text-brand">
          <FolderTree className="size-4" aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold text-foreground transition group-hover:text-brand">
            {node.title}
          </span>
          <span className="mt-0.5 block text-3xs text-muted-foreground">
            {node.topicCount} 个主题
            {childIndexes.length > 0 ? ` · ${childIndexes.length} 个子索引` : ""}
          </span>
        </span>
      </Link>

      {visibleTopics.length > 0 ? (
        <ul className="mt-2.5 flex-1 space-y-0.5">
          {visibleTopics.map((topic) => (
            <li key={topic.id}>
              <TopicLink topic={topic} />
            </li>
          ))}
          {directTopics.length > visibleTopics.length ? (
            <li className="px-1.5 pt-0.5 text-3xs text-muted-foreground">
              还有 {directTopics.length - visibleTopics.length} 个主题，见索引页
            </li>
          ) : null}
        </ul>
      ) : (
        <p className="mt-2.5 flex-1 px-1.5 text-3xs leading-relaxed text-muted-foreground">
          这个索引还没有直属主题。
        </p>
      )}

      {childIndexes.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5 border-t border-foreground/[0.08] pt-2">
          {childIndexes.map((child) => (
            <Link
              key={child.id}
              href={`/docs/${child.id}`}
              className="inline-flex max-w-full items-center gap-1 rounded-lg border border-foreground/10 bg-background/60 px-1.5 py-0.5 text-3xs text-muted-foreground transition hover:border-brand/35 hover:text-foreground"
            >
              <FolderTree className="size-3 shrink-0 opacity-60" aria-hidden />
              <span className="truncate">{child.title}</span>
              <span className="shrink-0 tabular-nums opacity-60">{child.topicCount}</span>
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function UnplacedCard({ topics }: { topics: WikiNavTopic[] }) {
  const visible = topics.slice(0, WIKI_INDEX_LIMITS.navTopicsPerIndex);
  return (
    <div className="flex flex-col rounded-xl border border-dashed border-foreground/15 bg-card/40 p-3.5">
      <div className="flex items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-foreground/12 text-muted-foreground">
          <Inbox className="size-4" aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold text-foreground">未归入索引</span>
          <span className="mt-0.5 block text-3xs text-muted-foreground">
            {topics.length} 个主题还没有父索引
          </span>
        </span>
      </div>
      <ul className="mt-2.5 flex-1 space-y-0.5">
        {visible.map((topic) => (
          <li key={topic.id}>
            <TopicLink topic={topic} />
          </li>
        ))}
        {topics.length > visible.length ? (
          <li className="px-1.5 pt-0.5 text-3xs text-muted-foreground">
            还有 {topics.length - visible.length} 个主题，去全部主题查看
          </li>
        ) : null}
      </ul>
      <Link
        href="/docs/wiki?view=all"
        className="mt-2 inline-flex items-center gap-1 self-start rounded px-1.5 py-1 text-3xs text-muted-foreground transition hover:text-foreground"
      >
        全部主题 <ArrowRight className="size-3" />
      </Link>
    </div>
  );
}

function TopicLink({ topic }: { topic: WikiNavTopic }) {
  return (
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
  );
}
