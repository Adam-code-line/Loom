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
 * 待裁决队列 /docs/wiki/adjudications（第二大脑能力补全方案 F2）。
 *
 * 汇总主题页/正文的「待确认」与体检发现的疑似矛盾。检测只读、不复制数据；
 * 页面一次只展示一条，可跳过、不追求清空。裁决记录本身不改文档；
 * 只有用户显式点「让 AI 按我的裁决起草提案」才会派发 custom 任务走提案。
 */
export const dynamic = "force-dynamic";

export default async function WikiAdjudicationsPage({
  searchParams,
}: {
  searchParams: Promise<{ item?: string }>;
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
  const countLabel = adjudications.scanTruncated
    ? `至少 ${adjudications.total} 条`
    : `${adjudications.total} 条`;

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={[{ label: "知识库", href: "/docs/wiki" }, { label: "待裁决" }]}
        meta={<span className="shrink-0 text-xs text-muted-foreground">{countLabel}</span>}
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
              来源只有两处：主题页 / 正文里的「待确认」与体检发现的疑似矛盾。检测每次读时重算，
              不复制一份数据。
            </p>
            <p>
              裁决只记录「决定 + 你 + 时间」，让这条不再出现；不会自动改文档。
              「让 AI 按我的裁决起草提案」会派发任务，产出待签收的修改提案，你签收前正文不变。
            </p>
            <dl className="grid grid-cols-2 gap-2 border-t border-foreground/[0.06] pt-3">
              <div>
                <dt className="text-3xs text-muted-foreground">待裁决</dt>
                <dd className="text-xs tabular-nums text-foreground">{countLabel}</dd>
              </div>
              <div>
                <dt className="text-3xs text-muted-foreground">已扫描文档</dt>
                <dd className="text-xs tabular-nums text-foreground">
                  {adjudications.scannedDocs} 篇
                </dd>
              </div>
            </dl>
            <p className="border-t border-foreground/[0.06] pt-3 text-3xs leading-relaxed">
              低频率手工活：一次只看一条，先跳过也没关系，不追求把清单清空。
            </p>
          </aside>
        }
      >
        <div className="space-y-4">
          <WikiSectionTabs sections={sections} activeKey={section.key} />
          <div>
            <h1 className="text-sm font-medium text-foreground">待裁决</h1>
            <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
              矛盾与「待确认」请你看一眼：采纳一侧、保留双方并写明适用条件、或写一句正确说法。
              裁决只记录判断，不自动改文档；需要 AI 动手时再点起草提案。
            </p>
          </div>

          {adjudications.scanTruncated ? (
            <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-2xs leading-relaxed text-amber-700 dark:text-amber-300">
              只扫描了最近 {adjudications.scannedDocs} 篇可见文档（上限 {ADJUDICATION_SCAN_CAP} 篇），
              更早文档里的分歧尚未计入，当前数量是下界。
            </p>
          ) : null}
          {adjudications.truncated ? (
            <p className="rounded-lg border border-foreground/10 bg-muted/30 px-3 py-2 text-2xs leading-relaxed text-muted-foreground">
              共 {adjudications.total} 条，本页只列出前 {adjudications.items.length} 条；处理完刷新后会补上其余条目。
            </p>
          ) : null}
          {adjudications.topicsTruncated ? (
            <p className="rounded-lg border border-foreground/10 bg-muted/30 px-3 py-2 text-2xs leading-relaxed text-muted-foreground">
              所属主题页只映射了前 500 个可见主题页，个别条目的主题归属可能缺失。
            </p>
          ) : null}

          <AdjudicationQueue items={adjudications.items} initialKey={params.item} />
        </div>
      </KnowledgeShell>
    </AppShell>
  );
}
