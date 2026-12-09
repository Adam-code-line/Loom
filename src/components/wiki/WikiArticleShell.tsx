import type { ReactNode } from "react";

import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { WikiSpaceTabs } from "@/components/wiki/WikiSpaceTabs";
import type { WikiCatalogPage } from "@/components/wiki/types";
import type { WikiSpace } from "@/lib/wiki/navigation";
import type { TopicCard, TopicCategory } from "@/lib/wiki/topics";

/**
 * 文章阅读页的 Wiki 壳（docs/Wiki主界面重构方案.md §6.6）。
 *
 * 只加「空间 Tab + 常驻左栏」，**不加右栏**——编辑器自身已有评论旁注栏，
 * 同一侧叠两套右栏会把正文挤没。页面工具（来源、相关文档、反链）
 * 继续放在正文之后。note 文档不套这一层。
 */
export function WikiArticleShell({
  spaces,
  activeSpace,
  categories,
  activeCategory,
  commonPages,
  indexPages,
  pendingCount,
  unfiledCount,
  children,
}: {
  spaces: WikiSpace[];
  activeSpace: string;
  categories: TopicCategory[];
  activeCategory?: string;
  commonPages: TopicCard[];
  indexPages: WikiCatalogPage[];
  pendingCount: number;
  unfiledCount: number;
  children: ReactNode;
}) {
  return (
    <KnowledgeShell
      spaceTabs={<WikiSpaceTabs spaces={spaces} activeSpace={activeSpace} />}
      sidebar={
        <KnowledgeSidebar
          space={activeSpace}
          view="home"
          categories={categories}
          activeCategory={activeCategory}
          commonPages={commonPages}
          indexPages={indexPages}
          pendingCount={pendingCount}
          unfiledCount={unfiledCount}
        />
      }
    >
      <div className="min-w-0 [--doc-rail-top:106px] [--doc-sticky-top:106px]">{children}</div>
    </KnowledgeShell>
  );
}
