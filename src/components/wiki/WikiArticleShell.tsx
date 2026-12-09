import type { ReactNode } from "react";

import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { SpaceSwitcher } from "@/components/knowledge/SpaceSwitcher";
import type { WikiCatalogPage } from "@/components/wiki/types";
import type { WikiSpace } from "@/lib/wiki/navigation";
import type { TopicCard, TopicCategory } from "@/lib/wiki/topics";

/**
 * 文章阅读页的 Wiki 壳（过渡形态）。
 *
 * 只加「常驻左栏」，**不加右栏**——编辑器自身已有评论旁注栏，
 * 同一侧叠两套右栏会把正文挤没。空间不再占顶部 Tab，改为左栏顶部选择器。
 * 下一步（阅读镜头）会把这层换成「目录 / 同空间」的阅读左栏。
 */
export function WikiArticleShell({
  spaces,
  activeSpace,
  totalTopics,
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
  totalTopics: number;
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
      sidebar={
        <KnowledgeSidebar
          header={
            <SpaceSwitcher
              spaces={spaces}
              activeSpace={activeSpace}
              totalTopics={totalTopics}
            />
          }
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
      <div className="min-w-0 [--doc-rail-top:73px] [--doc-sticky-top:73px]">{children}</div>
    </KnowledgeShell>
  );
}
