import { redirect } from "next/navigation";

import { AppShell } from "@/components/layout/AppShell";
import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { SectionSwitcher } from "@/components/knowledge/SectionSwitcher";
import { AdjudicationQueue } from "@/components/wiki/AdjudicationQueue";
import { WikiIndexTreeNav } from "@/components/wiki/WikiIndexTreeNav";
import { WikiSectionTabs } from "@/components/wiki/WikiSectionTabs";
import { sessionUser } from "@/lib/session";
import { buildWikiIndexNav } from "@/lib/wiki/index-nav";
import {
  ADJUDICATION_SCAN_CAP,
  loadAdjudications,
} from "@/lib/wiki/adjudication-load";
import { loadKnowledgeBadges, loadTopicIndex } from "@/lib/wiki/load";
import { loadWikiIndexTree } from "@/lib/wiki/load-index-tree";
import {
  buildIndexSections,
  findWikiSection,
  pickCommonPages,
  SECTION_ALL_KEY,
  topicsInSection,
} from "@/lib/wiki/navigation";

/**
 * 待裁决 /docs/wiki/adjudications（第二大脑能力补全方案 F2；2026-12-17 简化）。
 *
 * 只汇总文档里显式留下的「## 待确认」与行内 ⚠ 标记（疑似矛盾留在体检报告）；
 * 一篇文档一张卡片、一次记录整篇。最近 30 天没有更新的文档折叠到「更早」。
 * 不显示全库待办总数；裁决记录本身不改文档，只有显式点「让 AI 起草提案」才派 custom 任务。
 */
export const dynamic = "force-dynamic";

export default async function WikiAdjudicationsPage({
  searchParams,
}: {
  searchParams: Promise<{ doc?: string }>;
}) {
  const params = await searchParams;
  const user = await sessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/docs/wiki/adjudications")}`);

  const [bundle, adjudications, badges, navigation] = await Promise.all([
    loadTopicIndex(user.id),
    loadAdjudications(user.id),
    loadKnowledgeBadges(user.id),
    loadWikiIndexTree(user.id),
  ]);
  const index = bundle.index;
  const indexNav = buildWikiIndexNav(navigation);
  const sections = buildIndexSections(indexNav, index.topics);
  const section = findWikiSection(sections, SECTION_ALL_KEY);
  const sectionTopics = topicsInSection(index.topics, section);

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={[{ label: "知识库", href: "/docs/wiki" }, { label: "待裁决" }]}
      />
      <KnowledgeShell
        sidebar={
          <KnowledgeSidebar
            header={<SectionSwitcher sections={sections} activeKey={section.key} />}
            section={section.key}
            view="adjudications"
            indexTree={<WikiIndexTreeNav nav={indexNav} />}
            commonPages={pickCommonPages(sectionTopics, 5)}
            unfiledCount={index.stats.unfiledCount}
            badges={badges}
          />
        }
        rail={
          <aside className="space-y-3 rounded-xl border border-foreground/10 bg-card/60 p-4 text-2xs leading-relaxed text-muted-foreground lg:sticky lg:top-[var(--knowledge-sticky-top,122px)]">
            <p className="text-xs font-medium text-foreground">关于待裁决</p>
            <p>
              来源只有作者显式留下的两处：文档里的「## 待确认」小节与正文行内 ⚠ 标记。
              体检发现的疑似矛盾留在体检报告里，不进入这份清单。检测每次读时重算，不复制一份数据。
            </p>
            <p>
              裁决只记录「决定 + 你 + 时间」，让这篇的待确认不再出现；不会自动改文档。
              「让 AI 按我的裁决起草提案」会派发任务，产出待签收的修改提案，你签收前正文不变。
            </p>
            <p className="border-t border-foreground/[0.06] pt-3 text-3xs leading-relaxed">
              低频率手工活：一次只看一篇，可跳过可回退，不追求把清单清空。
              30 天没有更新的文档收在「更早」折叠区。
            </p>
          </aside>
        }
      >
        <div className="space-y-4">
          <WikiSectionTabs sections={sections} activeKey={section.key} />
          <div>
            <h1 className="text-sm font-medium text-foreground">待裁决</h1>
            <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
              文档里留下的「待确认」请你看一眼：整篇都已核实就保留现状，需要更正就写一句正确说法。
              裁决只记录判断，不自动改文档；需要 AI 动手时再点起草提案。
            </p>
          </div>

          {adjudications.scanTruncated ? (
            <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-2xs leading-relaxed text-amber-700 dark:text-amber-300">
              最近与更早的可见文档各有扫描上限（各 {ADJUDICATION_SCAN_CAP} 篇），超出的文档尚未计入，
              这份清单可能不完整。
            </p>
          ) : null}
          {adjudications.truncated ? (
            <p className="rounded-lg border border-foreground/10 bg-muted/30 px-3 py-2 text-2xs leading-relaxed text-muted-foreground">
              本页只列出前 {adjudications.items.length} 篇文档；处理完刷新后会补上其余文档。
            </p>
          ) : null}
          {adjudications.topicsTruncated ? (
            <p className="rounded-lg border border-foreground/10 bg-muted/30 px-3 py-2 text-2xs leading-relaxed text-muted-foreground">
              所属主题页只映射了前 500 个可见主题页，个别文档的主题归属可能缺失。
            </p>
          ) : null}

          <AdjudicationQueue items={adjudications.items} initialDocId={params.doc} />
        </div>
      </KnowledgeShell>
    </AppShell>
  );
}
