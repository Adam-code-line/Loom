import type { ReactNode } from "react";

import { WikiSidebar } from "@/components/wiki/WikiSidebar";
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
    <>
      <WikiSpaceTabs spaces={spaces} activeSpace={activeSpace} />
      <div className="mx-auto w-full max-w-[1440px] px-4 pb-12 pt-4 print:max-w-none print:px-0 print:pb-0">
        <div className="grid gap-6 xl:grid-cols-[208px_minmax(0,1fr)] print:block">
          <WikiSidebar
            space={activeSpace}
            categories={categories}
            activeCategory={activeCategory}
            view="portal"
            commonPages={commonPages}
            indexPages={indexPages}
            pendingCount={pendingCount}
            unfiledCount={unfiledCount}
          />
          <div className="min-w-0 [--doc-rail-top:106px] [--doc-sticky-top:106px]">{children}</div>
        </div>
      </div>
    </>
  );
}
