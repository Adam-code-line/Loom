import type { ReactNode } from "react";
import Link from "next/link";
import {
  Boxes,
  MessageSquarePlus,
  Network,
  Sparkles,
  Star,
  Wrench,
} from "lucide-react";

import { CategoryMark } from "@/components/wiki/CategoryMark";
import { StatusDot } from "@/components/wiki/TopicStatusMark";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { formatRelativeTime } from "@/lib/format";
import type { TopicCard, TopicIndex } from "@/lib/wiki/topics";

/**
 * Wiki 右信息栏（方案 §4.5）：重要主题 → 最近编译 → 快捷工具 → 库状态。
 *
 * ≥1024px 时 sticky 在右侧；窄屏按同一顺序排到主内容之后，不固定。
 * 重要主题与最近编译互斥（最近编译剔除已出现在重要主题的卡片），
 * 同一主题不在首屏出现两次。
 */
export function WikiRail({
  important,
  recent,
  stats,
}: {
  important: TopicCard[];
  recent: TopicCard[];
  stats: TopicIndex["stats"];
}) {
  return (
    <aside className="min-w-0">
      <div className="space-y-4 lg:sticky lg:top-24">
        <RailSection title="重要主题" icon={<Star className="size-3.5 text-brand" />} delay={0}>
          {important.length > 0 ? (
            <ul className="space-y-0.5">
              {important.map((card) => (
                <li key={card.id}>
                  <Link
                    href={`/docs/${card.id}`}
                    className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1.5 transition hover:bg-secondary/50"
                  >
                    <CategoryMark
                      categoryKey={card.categoryKey}
                      categoryName={card.categoryName}
                      className="size-5 rounded"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-foreground">
                        {card.title}
                      </span>
                      <span className="mt-0.5 block truncate text-3xs text-muted-foreground">
                        {card.categoryName} · {card.sourceCount} 篇
                      </span>
                    </span>
                    <StatusDot status={card.status} />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="rounded-lg border border-dashed border-foreground/15 px-3 py-3 text-2xs leading-relaxed text-muted-foreground">
              还没有主题页。等库里出现同主题文档，编译结果会先出现在这里。
            </p>
          )}
        </RailSection>

        {recent.length > 0 ? (
          <RailSection title="最近编译" icon={<Sparkles className="size-3.5 text-brand" />} delay={40}>
            <ol className="relative space-y-2 border-l border-foreground/10 pl-3">
              {recent.map((card) => (
                <li key={card.id} className="relative">
                  <span
                    aria-hidden
                    className="absolute -left-[15px] top-1.5 size-1.5 rounded-full bg-brand/60"
                  />
                  <Link href={`/docs/${card.id}`} className="group block min-w-0">
                    <span className="block truncate text-xs text-foreground transition group-hover:text-brand">
                      {card.title}
                    </span>
                    <span className="mt-0.5 block text-3xs text-muted-foreground">
                      {formatRelativeTime(card.updatedAt)} · {card.sourceCount} 篇来源
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          </RailSection>
        ) : null}

        <RailSection title="快捷工具" icon={<Wrench className="size-3.5 text-muted-foreground" />} delay={80}>
          <div className="grid grid-cols-2 gap-1.5">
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
        </RailSection>

        <RailSection title="库状态" icon={<Boxes className="size-3.5 text-muted-foreground" />} delay={120}>
          <p className="text-2xs leading-relaxed text-muted-foreground">
            <span className="text-foreground">{stats.topicCount} 个主题</span>
            <span aria-hidden> · </span>
            覆盖 {stats.coveredDocs}/{stats.totalDocs} 篇
            <span aria-hidden> · </span>
            {stats.pendingCount} 个待编译
            {stats.draftCount > 0 ? (
              <>
                <span aria-hidden> · </span>
                {stats.draftCount} 份草稿
              </>
            ) : null}
            {stats.lastCompiledAt ? (
              <>
                <span aria-hidden> · </span>
                最近编译 {formatRelativeTime(stats.lastCompiledAt)}
              </>
            ) : null}
          </p>
        </RailSection>
      </div>
    </aside>
  );
}

const TOOL_CLASS =
  "flex items-center justify-center gap-1.5 rounded-lg border border-foreground/10 bg-card px-2 py-2 text-2xs text-foreground transition hover:border-brand/40 hover:text-brand";

function RailSection({
  title,
  icon,
  children,
  delay = 0,
}: {
  title: string;
  icon: ReactNode;
  children: ReactNode;
  delay?: number;
}) {
  return (
    <section
      className="rise-in rounded-xl border border-foreground/10 bg-card/70 p-3.5 shadow-panel"
      style={{ animationDelay: `${delay}ms` }}
    >
      <h2 className="flex items-center gap-1.5 text-2xs font-medium text-foreground">
        {icon}
        {title}
      </h2>
      <div className="mt-2.5">{children}</div>
    </section>
  );
}
