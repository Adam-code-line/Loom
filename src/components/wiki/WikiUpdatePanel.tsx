import Link from "next/link";
import { ChevronDown, Clock } from "lucide-react";

import { StatusDot } from "@/components/wiki/TopicStatusMark";
import { UnfiledDisclosure } from "@/components/wiki/UnfiledDisclosure";
import { SectionHeading } from "@/components/wiki/WikiHomeSections";
import { WikiSinceLastVisitTracker } from "@/components/wiki/WikiSinceLastVisit";
import {
  CompactUpdateRow,
  WikiIndexUpdateHint,
  WikiNewBadge,
  updateHref,
  updateMeta,
} from "@/components/wiki/WikiUpdateParts";
import { formatRelativeTime } from "@/lib/format";
import type { WikiRecentUpdate } from "@/lib/wiki/navigation";
import { categoryAccentVar } from "@/lib/wiki/style";
import type { UnfiledDoc } from "@/lib/wiki/topics";
import type { WikiSinceLastVisit, WikiUpdateEntry } from "@/lib/wiki/updates-pure";
import { newUpdateIdsOf } from "@/lib/wiki/updates-view";
import { cn } from "@/lib/utils";

/**
 * 知识库首页统一更新面板（docs/04-知识区与Wiki/索引即分区方案.md §5.2）：
 * 一张卡收拢「自你上次来」摘要行、索引变动、主题页更新、来源文档更新（默认折叠）
 * 与未归档底栏（§6.1 同一信息只出现一次）。
 *
 * 数据全部由 RSC 传入（`loadWikiSectionUpdates` / `loadWikiSinceLastVisit` / TopicIndex），
 * 组件不查库、不造数；「新」标记来自旧游标算出的「自你上次来」摘要 id 集合。
 * 标题与「精选主题」「分区目录」同款提到卡外；卡片给最小高度、列表区 flex-1 撑开，
 * 未归档底栏贴底，页面首屏就产生滚动条，展开/收起折叠行时不再反复出现/消失。
 */
export function WikiUpdatePanel({
  updates,
  indexEntries = [],
  indexTotal = 0,
  indexTruncated = false,
  docUpdates = [],
  docTotal,
  docTruncated = false,
  docUpdatesHref,
  allUpdatesHref = "/docs/wiki/updates",
  sinceLastVisit = null,
  trackWikiSeen = false,
  unfiledDocs = [],
  unfiledTotal = 0,
}: {
  updates: WikiRecentUpdate[];
  /** 索引级条目（F1）：收进面板顶部，1 条单行 / 多条折叠。 */
  indexEntries?: WikiUpdateEntry[];
  indexTotal?: number;
  indexTruncated?: boolean;
  /** 文档级条目：默认折叠在展开项里（F1 拍板 #4）。 */
  docUpdates?: WikiUpdateEntry[];
  /** 文档级命中总数（未截断时精确；截断时是下限）。 */
  docTotal?: number;
  docTruncated?: boolean;
  docUpdatesHref?: string;
  allUpdatesHref?: string;
  /** 「自你上次来」摘要（仅「全部」默认门户视图非空）。 */
  sinceLastVisit?: WikiSinceLastVisit | null;
  /** 为 true 时挂载游标追踪（首次访问也会静默建立 wikiSeenAt）。 */
  trackWikiSeen?: boolean;
  unfiledDocs?: UnfiledDoc[];
  unfiledTotal?: number;
}) {
  const docsCount = docTotal ?? docUpdates.length;
  const hasUpdates =
    updates.length > 0 ||
    indexEntries.length > 0 ||
    docUpdates.length > 0 ||
    (sinceLastVisit?.total ?? 0) > 0;
  if (!hasUpdates && unfiledTotal <= 0) return null;

  const newIds = newUpdateIdsOf(sinceLastVisit);
  const isNew = (id: string) => newIds.has(id);

  return (
    <section>
      {hasUpdates ? (
        <SectionHeading
          title="最近更新"
          hint="按更新时间倒序"
          action={{ href: allUpdatesHref, label: "全部更新" }}
        />
      ) : null}
      <div
        id="wiki-updates"
        className={cn(
          "scroll-mt-24 rounded-xl border border-foreground/10 bg-card/60 shadow-panel",
          hasUpdates && "mt-2.5 flex min-h-[28rem] flex-col",
        )}
      >
        {hasUpdates ? (
          <>
            {trackWikiSeen ? <WikiSinceLastVisitTracker summary={sinceLastVisit} /> : null}
            <div className="flex-1 px-2.5 pb-2 pt-2">
              {indexEntries.length > 0 ? (
                <WikiIndexUpdateHint
                  entries={indexEntries}
                  total={indexTotal}
                  truncated={indexTruncated}
                  newIds={newIds}
                />
              ) : null}
              {updates.length > 0 ? (
                <ol className="space-y-0.5">
                  {updates.map((update) => (
                    <li key={update.id}>
                      <RecentUpdateRow update={update} isNew={isNew(update.id)} />
                    </li>
                  ))}
                </ol>
              ) : indexEntries.length === 0 && docUpdates.length === 0 ? (
                <p className="px-1.5 text-2xs text-muted-foreground">最近还没有主题页更新。</p>
              ) : null}
              {docUpdates.length > 0 ? (
                <details className="group details-fold mt-1">
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-2xs text-muted-foreground transition hover:bg-secondary/40">
                    <ChevronDown
                      className="size-3 shrink-0 transition-transform duration-base ease-weave group-open:rotate-180 motion-reduce:transition-none"
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate">
                      来源文档更新 {docsCount} 条
                      <span className="ml-1 text-3xs">（新增 / 编辑，默认折叠）</span>
                    </span>
                    {docUpdates.some((entry) => isNew(entry.id)) ? <WikiNewBadge /> : null}
                  </summary>
                  <ul className="space-y-0.5 border-t border-foreground/10 py-1">
                    {docUpdates.map((entry) => (
                      <li key={entry.id}>
                        <CompactUpdateRow entry={entry} isNew={isNew(entry.id)} />
                      </li>
                    ))}
                  </ul>
                  {docTruncated && docUpdatesHref ? (
                    <Link
                      href={docUpdatesHref}
                      className="block border-t border-foreground/10 px-1.5 py-1.5 text-2xs text-muted-foreground transition hover:text-foreground"
                    >
                      查看全部文档更新 →
                    </Link>
                  ) : null}
                </details>
              ) : null}
            </div>
          </>
        ) : null}
        <UnfiledDisclosure docs={unfiledDocs} total={unfiledTotal} />
      </div>
    </section>
  );
}

function RecentUpdateRow({
  update,
  isNew = false,
}: {
  update: WikiRecentUpdate;
  isNew?: boolean;
}) {
  const href = updateHref(update);
  const meta = updateMeta(update);
  const content = (
    <>
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full"
        style={{ background: `hsl(var(${categoryAccentVar(update.categoryKey)}))` }}
      />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate text-xs text-foreground transition group-hover:text-brand">
            {update.title}
          </span>
          {isNew ? <WikiNewBadge /> : null}
        </span>
        {meta ? (
          <span className="mt-0.5 block truncate text-3xs text-muted-foreground" title={meta}>
            {meta}
          </span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-1 text-3xs text-muted-foreground">
        <Clock className="size-3" aria-hidden />
        {formatRelativeTime(update.updatedAt)}
      </span>
      {update.status ? <StatusDot status={update.status} /> : null}
    </>
  );
  return href ? (
    <Link
      href={href}
      className="group flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1.5 transition hover:bg-secondary/40"
    >
      {content}
    </Link>
  ) : (
    <div className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1.5">{content}</div>
  );
}
