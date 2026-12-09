import Link from "next/link";
import { Boxes, MessageSquarePlus, Network, Sparkles, Wrench } from "lucide-react";

import { KnowledgeRail, KnowledgeRailSection } from "@/components/knowledge/KnowledgeRail";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { formatRelativeTime } from "@/lib/format";

/**
 * 全部文档右栏：库状态 / 最近主题 / 快捷入口。
 * 与知识库右栏共用 KnowledgeRail 的吸顶、滚动与卡片样式。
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
    <KnowledgeRail>
      <KnowledgeRailSection
        title="库状态"
        icon={<Boxes className="size-3.5 text-muted-foreground" />}
      >
        <p className="text-2xs leading-relaxed text-muted-foreground">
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
          打开知识库首页 →
        </Link>
      </KnowledgeRailSection>

      {recentTopics.length > 0 ? (
        <KnowledgeRailSection
          title="最近主题"
          icon={<Sparkles className="size-3.5 text-brand" aria-hidden />}
        >
          <ol className="space-y-1.5">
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
        </KnowledgeRailSection>
      ) : null}

      <KnowledgeRailSection
        title="快捷入口"
        icon={<Wrench className="size-3.5 text-muted-foreground" />}
      >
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
      </KnowledgeRailSection>
    </KnowledgeRail>
  );
}

const TOOL_CLASS =
  "flex items-center justify-center gap-1.5 rounded-lg border border-foreground/10 bg-card px-2 py-2 text-2xs text-foreground transition hover:border-brand/40 hover:text-brand";
