import type { ReactNode } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  FileText,
  Loader2,
  Sparkles,
  Star,
} from "lucide-react";

import { DedupBriefButton } from "@/components/tasks/DedupBriefButton";
import { QuickDispatch } from "@/components/tasks/QuickDispatch";
import { TaskAutoRefresh } from "@/components/tasks/TaskAutoRefresh";
import { CompileTopicButton } from "@/components/wiki/CompileTopicButton";
import { formatRelativeTime } from "@/lib/format";
import type { TopicCard, TopicIndex, TopicStatus } from "@/lib/wiki/topics";

/**
 * Wiki 首页主体（docs/主题视图与分层知识图谱方案.md §4.2）。
 *
 * 首屏先回答"今天有什么"与"最重要的主题是什么"，然后才是统计、分类、
 * 主题卡、待编译、最近编译与未归档。所有数字都来自 RSC 传入的 TopicIndex，
 * 组件不造数据。
 */

export interface WikiBriefView {
  state: "active" | "pending" | "doc" | "empty";
  title?: string;
  preview?: string;
  timeLabel?: string;
  isToday?: boolean;
  taskId?: string;
  taskStatus?: string;
  docId?: string;
}

export interface WikiCatalogPage {
  id: string;
  title: string;
}

const STATUS_LABEL: Record<TopicStatus, string> = {
  ok: "",
  partial: "部分完成",
  stale: "可能过期",
  broken: "引用失效",
  empty: "来源不足",
};

const STATUS_CLASS: Record<TopicStatus, string> = {
  ok: "",
  partial: "border-brand/30 bg-brand/5 text-brand",
  stale: "border-foreground/15 bg-secondary/60 text-foreground/70",
  broken: "border-destructive/30 bg-destructive/5 text-destructive",
  empty: "border-foreground/15 bg-secondary/60 text-muted-foreground",
};

const STATUS_HINT: Record<TopicStatus, string> = {
  ok: "",
  partial: "标题或摘要标了「部分完成」",
  stale: "有来源文档的更新时间晚于主题页（启发式，不自动重编译）",
  broken: "sourceDocIds 里有已删除的文档",
  empty: "有效来源不足 2 篇",
};

function StatusChip({ status }: { status: TopicStatus }) {
  if (status === "ok") return null;
  return (
    <span
      title={STATUS_HINT[status]}
      className={`rounded border px-1 py-0.5 text-3xs ${STATUS_CLASS[status]}`}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}

function SectionTitle({
  title,
  hint,
  extra,
}: {
  title: string;
  hint?: string;
  extra?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <div>
        <h2 className="text-sm font-semibold tracking-tight text-foreground">{title}</h2>
        {hint ? <p className="mt-0.5 text-2xs text-muted-foreground">{hint}</p> : null}
      </div>
      {extra}
    </div>
  );
}

function BriefCard({ brief }: { brief: WikiBriefView }) {
  return (
    <section className="rounded-2xl border border-brand/25 bg-brand/[0.04] px-5 py-5 shadow-panel lg:col-span-2">
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-1.5 text-xs font-medium text-brand">
          <CalendarClock className="size-3.5" />
          今日上下文
        </p>
        {brief.state === "active" ? (
          <span className="rounded-full border border-brand/30 bg-card px-2 py-0.5 text-3xs text-brand">
            {brief.taskStatus === "queued" ? "排队中" : "生成中"}
          </span>
        ) : brief.state === "pending" || brief.state === "doc" ? (
          <span className="rounded-full border border-foreground/12 bg-card px-2 py-0.5 text-3xs text-muted-foreground">
            {brief.state === "pending" ? "待签收" : "已定稿"} · {brief.timeLabel}
          </span>
        ) : null}
      </div>

      {brief.state === "active" ? (
        <div className="mt-3">
          <div className="flex items-center gap-2 text-sm font-medium text-foreground">
            <Loader2 className="size-4 animate-spin text-brand" />
            正在生成今日上下文…
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            Agent 正在汇总近两天的变更与待办，完成后以「待签收」出现在这里。
          </p>
          {brief.taskId ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-2xs">
              <Link href={`/tasks/${brief.taskId}`} className="text-brand transition hover:underline">
                查看任务进度 →
              </Link>
            </div>
          ) : null}
        </div>
      ) : brief.state === "pending" || brief.state === "doc" ? (
        <>
          <h1 className="mt-2 text-lg font-semibold tracking-tight text-foreground">
            {brief.title}
          </h1>
          <p className="mt-2 line-clamp-5 whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">
            {brief.preview || "（暂无内容预览）"}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {brief.state === "pending" ? (
              <Link
                href="/today?view=all#review"
                className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-2xs font-medium text-background transition hover:opacity-90"
              >
                <CheckCircle2 className="size-3.5" />
                去签收
              </Link>
            ) : brief.docId ? (
              <Link
                href={`/docs/${brief.docId}`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-2xs font-medium text-background transition hover:opacity-90"
              >
                阅读全文 <ArrowRight className="size-3.5" />
              </Link>
            ) : null}
            {brief.isToday ? null : (
              <QuickDispatch
                kind="daily_brief"
                source="wiki"
                busyLabel="正在生成今日上下文…"
                className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/12 bg-card px-3 py-1.5 text-2xs font-medium text-foreground transition hover:border-brand/40 disabled:opacity-60"
              >
                刷新今日上下文
              </QuickDispatch>
            )}
          </div>
        </>
      ) : (
        <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground">
            还没有生成今天的内容。让 Agent 扫一遍近两天的变更与待办，写一份《今日上下文》。
          </p>
          <QuickDispatch
            kind="daily_brief"
            source="wiki"
            busyLabel="正在生成今日上下文…"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-2xs font-medium text-background transition hover:opacity-90 disabled:opacity-50"
          >
            生成今日上下文
          </QuickDispatch>
        </div>
      )}
    </section>
  );
}

function TopicCardView({ card }: { card: TopicCard }) {
  return (
    <Link
      href={`/docs/${card.id}`}
      className="group flex min-h-36 flex-col rounded-2xl border border-foreground/10 bg-card px-4 py-3.5 shadow-panel transition hover:border-brand/35 hover:shadow-panel-lg"
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-foreground">
          {card.title}
        </h3>
        {card.pinned ? (
          <Star className="mt-0.5 size-3.5 shrink-0 fill-brand/20 text-brand" aria-label="置顶" />
        ) : null}
      </div>
      <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted-foreground">
        {card.lead}
      </p>
      <div className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 pt-3 text-3xs text-muted-foreground">
        <span className="rounded border border-foreground/12 bg-secondary/50 px-1.5 py-0.5">
          {card.categoryName}
        </span>
        <span>{card.sourceCount} 篇来源</span>
        <span>{formatRelativeTime(card.updatedAt)}</span>
        <StatusChip status={card.status} />
      </div>
    </Link>
  );
}

export function WikiHome({
  index,
  brief,
  duplicateBriefCount,
  activeCategory,
  indexPages,
}: {
  index: TopicIndex;
  brief: WikiBriefView;
  duplicateBriefCount: number;
  activeCategory?: string;
  indexPages?: WikiCatalogPage[];
}) {
  const { stats } = index;
  const important = index.importantTopicIds
    .map((id) => index.topics.find((card) => card.id === id))
    .filter((card): card is TopicCard => Boolean(card))
    .slice(0, 3);
  const category = activeCategory
    ? index.categories.find((item) => item.key === activeCategory)
    : undefined;
  const visibleTopics = category
    ? index.topics.filter((card) => card.categoryKey === category.key)
    : index.topics;
  const recent = index.topics.slice(0, 5);
  const unfiled = index.unfiled.slice(0, 10);
  const topicById = new Map(index.topics.map((card) => [card.id, card]));
  const catalogPages = indexPages ?? [];

  return (
    <main className="mx-auto w-full max-w-6xl px-4 pb-10 pt-4">
      <TaskAutoRefresh active={brief.state === "active"} />

      <div className="grid gap-4 lg:grid-cols-3">
        <BriefCard brief={brief} />

        {/* 重要主题：置顶 → 来源数 → 更新时间，最多 3 条 */}
        {important.length > 0 ? (
          <section className="rounded-2xl border border-foreground/10 bg-card px-4 py-4 shadow-panel">
            <h2 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <Star className="size-3.5 text-brand" />
              重要主题
            </h2>
            <ul className="mt-3 space-y-2">
              {important.map((card) => (
                <li key={card.id}>
                  <Link
                    href={`/docs/${card.id}`}
                    className="block rounded-lg border border-transparent px-2 py-1.5 transition hover:border-foreground/10 hover:bg-secondary/40"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-medium text-foreground">
                        {card.title}
                      </span>
                      <span className="shrink-0 text-3xs text-muted-foreground">
                        {card.sourceCount} 篇
                      </span>
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-3xs text-muted-foreground">
                      {card.categoryName}
                      <StatusChip status={card.status} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <section className="rounded-2xl border border-dashed border-foreground/15 px-4 py-4 text-xs leading-relaxed text-muted-foreground">
            还没有主题页。等库里出现同主题文档，编译结果会先出现在这里。
          </section>
        )}
      </div>

      {duplicateBriefCount > 0 ? <DedupBriefButton count={duplicateBriefCount} /> : null}

      {/* 统计行：只保留一行，不做图表墙 */}
      <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
        <span className="text-foreground">{stats.topicCount} 个主题</span>
        <span aria-hidden>·</span>
        <span>
          覆盖 {stats.coveredDocs}/{stats.totalDocs} 篇
        </span>
        <span aria-hidden>·</span>
        <span>{stats.pendingCount} 个待编译</span>
        {stats.lastCompiledAt ? (
          <>
            <span aria-hidden>·</span>
            <span>最近编译 {formatRelativeTime(stats.lastCompiledAt)}</span>
          </>
        ) : null}
        {stats.draftCount > 0 ? (
          <>
            <span aria-hidden>·</span>
            <span>{stats.draftCount} 份草稿主题待确认</span>
          </>
        ) : null}
      </div>

      {/* 分类导航：只筛主题卡，不影响今日上下文 */}
      {index.categories.length > 0 ? (
        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-3xs text-muted-foreground">分类</span>
          <Link
            href="/docs/wiki"
            className={`rounded border px-1.5 py-0.5 text-3xs transition ${
              !category
                ? "border-brand/40 bg-brand/10 text-brand"
                : "border-foreground/12 bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground"
            }`}
          >
            全部
            <span className="ml-1 tabular-nums opacity-60">{index.topics.length}</span>
          </Link>
          {index.categories.map((item) => {
            const active = category?.key === item.key;
            return (
              <Link
                key={item.key}
                href={`/docs/wiki?cat=${encodeURIComponent(item.key)}`}
                className={`rounded border px-1.5 py-0.5 text-3xs transition ${
                  active
                    ? "border-brand/40 bg-brand/10 text-brand"
                    : "border-foreground/12 bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground"
                }`}
              >
                {item.name}
                <span className="ml-1 tabular-nums opacity-60">{item.docCount}</span>
              </Link>
            );
          })}
        </div>
      ) : null}

      {/* 主题卡 */}
      <section className="mt-6">
        <SectionTitle
          title={category ? `${category.name} · 主题` : "主题"}
          hint={
            visibleTopics.length === 0
              ? "这个分类下还没有主题页。"
              : "点开是浓缩结论；来源文档在主题页里逐条可追溯。"
          }
        />
        {visibleTopics.length > 0 ? (
          <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {visibleTopics.map((card) => (
              <TopicCardView key={card.id} card={card} />
            ))}
          </div>
        ) : null}
      </section>

      {/* 待确认：synthesis 草稿（签收后才成为主题） */}
      {index.draftTopics.length > 0 ? (
        <section className="mt-8">
          <SectionTitle
            title={`待确认（${index.draftTopics.length}）`}
            hint="编译产出的主题草稿；签收转正后才会进入主题卡。"
            extra={
              <Link href="/today?view=all" className="text-2xs text-muted-foreground hover:text-foreground">
                去任务台 →
              </Link>
            }
          />
          <ul className="mt-3 divide-y divide-foreground/[0.08] overflow-hidden rounded-xl border border-foreground/10 bg-card">
            {index.draftTopics.slice(0, 5).map((card) => (
              <li key={card.id}>
                <Link
                  href={`/docs/${card.id}`}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs transition hover:bg-secondary/40"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate text-foreground">{card.title}</span>
                  </span>
                  <span className="shrink-0 text-3xs text-muted-foreground">
                    {formatRelativeTime(card.updatedAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* 待编译（红链）：同标签 ≥3 篇且没有主题页覆盖 */}
      {index.pending.length > 0 ? (
        <section className="mt-8">
          <SectionTitle
            title={`待编译（${index.pending.length}）`}
            hint="同主题文档已经够多，但还没有主题页；编译结果仍走提案签收。"
          />
          <div className="mt-3 space-y-2">
            {index.pending.map((item) => (
              <div
                key={item.tag}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-foreground/20 bg-card/40 px-4 py-2.5"
              >
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-foreground">{item.tag}</p>
                  <p className="mt-0.5 text-3xs text-muted-foreground">
                    {item.docCount} 篇文档 · 尚未编译成主题页
                  </p>
                </div>
                <CompileTopicButton tag={item.tag} />
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* 最近编译 */}
      {recent.length > 0 ? (
        <section className="mt-8">
          <SectionTitle title="最近编译" hint="最近更新的主题页，回到最近读过的知识。" />
          <ul className="mt-3 divide-y divide-foreground/[0.08] overflow-hidden rounded-xl border border-foreground/10 bg-card">
            {recent.map((card) => (
              <li key={card.id}>
                <Link
                  href={`/docs/${card.id}`}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs transition hover:bg-secondary/40"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Sparkles className="size-3.5 shrink-0 text-brand" />
                    <span className="truncate text-foreground">{card.title}</span>
                    <StatusChip status={card.status} />
                  </span>
                  <span className="shrink-0 text-3xs text-muted-foreground">
                    {formatRelativeTime(card.updatedAt)} · {card.sourceCount} 篇来源
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* 目录：有索引页时先列索引页；再给按分类派生的两列目录。
          索引页是「人的入口」，v1 不自动写，只展示已存在的。 */}
      {catalogPages.length > 0 || index.categories.length > 0 ? (
        <section className="mt-8">
          <SectionTitle
            title={catalogPages.length > 0 ? "目录" : "目录（自动整理）"}
            hint={
              catalogPages.length > 0
                ? "索引页是人工维护的知识入口；下面是按分类派生的主题目录。"
                : "按分类派生，点主题直接进入；不会自动写索引页。"
            }
          />
          {catalogPages.length > 0 ? (
            <ul className="mt-3 flex flex-wrap gap-1.5">
              {catalogPages.map((page) => (
                <li key={page.id}>
                  <Link
                    href={`/docs/${page.id}`}
                    className="inline-flex items-center gap-1 rounded border border-brand/30 bg-brand/5 px-2 py-1 text-2xs text-brand transition hover:bg-brand/10"
                  >
                    {page.title}
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="mt-3 grid gap-4 rounded-xl border border-foreground/10 bg-card px-4 py-3 sm:grid-cols-2">
            {index.categories.map((item) => (
              <div key={item.key}>
                <p className="text-3xs font-medium text-muted-foreground">{item.name}</p>
                <ul className="mt-1.5 space-y-1">
                  {item.topicIds.map((id) => {
                    const card = topicById.get(id);
                    if (!card) return null;
                    return (
                      <li key={id}>
                        <Link
                          href={`/docs/${id}`}
                          className="flex items-center justify-between gap-2 rounded px-1 py-0.5 text-2xs text-foreground transition hover:bg-secondary/50"
                        >
                          <span className="truncate">{card.title}</span>
                          <span className="shrink-0 text-3xs text-muted-foreground">
                            {card.sourceCount} 篇
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* 未归档 */}
      {unfiled.length > 0 ? (
        <section className="mt-8">
          <SectionTitle
            title={`未归档文档（${stats.unfiledCount}）`}
            hint="还没有被任何主题覆盖；只做「看见」，不提供批量编译。"
            extra={
              <Link href="/docs" className="text-2xs text-muted-foreground hover:text-foreground">
                去文档列表 →
              </Link>
            }
          />
          <ul className="mt-3 divide-y divide-foreground/[0.08] overflow-hidden rounded-xl border border-foreground/10 bg-card">
            {unfiled.map((doc) => (
              <li key={doc.id}>
                <Link
                  href={`/docs/${doc.id}`}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 transition hover:bg-secondary/40"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-xs text-foreground">{doc.title}</span>
                    {doc.summary ? (
                      <span className="mt-0.5 block truncate text-3xs text-muted-foreground">
                        {doc.summary}
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-3xs text-muted-foreground">
                    {formatRelativeTime(doc.updatedAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* 空库：不造假数据，只给下一步 */}
      {index.topics.length === 0 && index.pending.length === 0 && index.draftTopics.length === 0 ? (
        <section className="mt-8 rounded-2xl border border-dashed border-foreground/15 p-10 text-center">
          <Sparkles className="mx-auto size-5 text-muted-foreground" />
          <p className="mt-3 text-sm text-muted-foreground">
            库里还没有主题页。先攒几篇同主题文档，Wiki 会把它们编译成浓缩主题。
          </p>
          <Link
            href="/docs"
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-xs font-medium text-background transition hover:opacity-90"
          >
            去文档列表 <ArrowRight className="size-3.5" />
          </Link>
        </section>
      ) : null}
    </main>
  );
}
