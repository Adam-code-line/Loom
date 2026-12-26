import { BRIEF_WINDOW_DAYS } from "@/lib/agent/brief-gate";
import { prisma } from "@/lib/db";
import { loadWikiIssues } from "@/lib/wiki/issues";
import { countTopicsByStatus } from "@/lib/wiki/navigation";
import type { KnowledgeBadges, TopicIndexBundle } from "@/lib/wiki/load";
import type { TopicStatus } from "@/lib/wiki/topics";
import {
  listWikiUpdates,
  WIKI_UPDATE_SCAN_CAP,
  type WikiUpdateContext,
  type WikiUpdateEntry,
} from "@/lib/wiki/updates";

import {
  buildActivityDays,
  buildFollowUpQuestions,
  buildTodayActions,
  buildTodayVerdict,
  resolveTodayState,
  TODAY_ACTIVITY_DAYS,
  type TodayAction,
  type TodayActivityDay,
  type TodayActivityEntry,
  type TodayState,
  type TodayVerdict,
} from "./digest-pure";

export {
  TODAY_ACTION_LIMIT,
  TODAY_ACTIVITY_DAYS,
  TODAY_DAY_ITEM_LIMIT,
  TODAY_FOLLOW_UP_LIMIT,
  TODAY_STATE_BADGE,
  type TodayAction,
  type TodayActionKind,
  type TodayActivityDay,
  type TodayActivityItem,
  type TodayState,
} from "./digest-pure";

/**
 * 今日上下文的读模型（docs/04-知识区与Wiki/今日上下文重构方案.md §5.3）。
 *
 * 依赖方向：today（应用装配层）→ agent / wiki / documents，单向。
 * 更新活动**复用「最近更新」的同一条读模型**（`listWikiUpdates`）：微条计数与
 * 悬浮条目因此和更新面板同源，不另写一套扫描与标题解析。
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 简报视图模型：`wiki-home` 取数、组件只读，两边共用一个形状（不再各写一份）。 */
export interface TodayBriefSnapshot {
  state: "active" | "pending" | "doc" | "empty";
  title?: string;
  preview?: string;
  timeLabel?: string;
  isToday?: boolean;
  taskId?: string;
  taskStatus?: string;
  docId?: string;
}

/** 更新活动：窗口内总量（判断 quiet / 写总评）+ 7 日微条 + 三级计数。 */
export interface TodayActivity {
  /** 近 `BRIEF_WINDOW_DAYS` 天的更新处数。 */
  recentCount: number;
  /** 近 7 天每日更新处数与悬浮摘要（最左最早，最右今天）。 */
  days: TodayActivityDay[];
  /** 近 7 天按层级的更新处数（与微条同窗口）。 */
  byLevel: { topic: number; doc: number; index: number };
  /** `recentCount` 被扫描上限截断时只是下界。 */
  truncated: boolean;
  /** `document` = 无更新日志（旧库 / 刚开功能）时的降级来源。 */
  source: "wiki_update" | "document";
}

/** 首屏渲染需要的全部数据（无函数、可直接传给展示组件）。 */
export interface TodayDigest {
  state: TodayState;
  /** 头部日期（MM-DD）。 */
  dateLabel: string;
  verdict: TodayVerdict;
  actions: TodayAction[];
  /** 被动作上限挡下的类别数（诚实标注「还有 N 类待处理」）。 */
  remainingActionKinds: number;
  activity: TodayActivity;
  /** 基于今日信号的建议提问（点击进入新对话，不是本地动作）。 */
  followUps: string[];
  brief: TodayBriefSnapshot;
  /** 索引基于最近 N 篇派生：为真时过期主题 / 待生成主题的计数是下界。 */
  indexTruncated: boolean;
}

export interface TodayDigestInput {
  ownerId: string;
  /** 已加载的 Wiki 读模型（`stats` / `topics` 直接复用，不再查一遍）。 */
  bundle: TopicIndexBundle;
  badges: KnowledgeBadges;
  brief: TodayBriefSnapshot;
  /** 页面已加载的导航树与主题卡：传入后更新流读模型不再重复取数。 */
  updateContext?: WikiUpdateContext;
  now?: Date;
}

/** 装配今日上下文视图（RSC 调用一次）。 */
export async function loadTodayDigest(input: TodayDigestInput): Promise<TodayDigest> {
  const now = input.now ?? new Date();
  const { index } = input.bundle;

  const staleTopics = countTopicsByStatus(index.topics, "stale" satisfies TopicStatus);
  const [activity, issues] = await Promise.all([
    loadActivity(input.ownerId, now, input.updateContext),
    loadWikiIssues(input.ownerId, { status: "open", limit: 1 }),
  ]);

  const counts = {
    pendingProposals: input.badges.pendingProposals,
    inboxDrafts: input.badges.inboxDrafts,
    staleTopics,
    wikiIssues: issues.counts.open,
    pendingTopics: index.stats.pendingCount,
  };
  const { actions, remainingKinds } = buildTodayActions(counts);

  const state = resolveTodayState({
    inFlight: input.brief.state === "active",
    totalDocs: index.stats.totalDocs,
    updatedInWindow: activity.recentCount,
    pendingProposals: counts.pendingProposals,
    inboxDrafts: counts.inboxDrafts,
  });

  const verdict = buildTodayVerdict({
    briefSummary:
      input.brief.state === "doc" || input.brief.state === "pending"
        ? input.brief.preview
        : null,
    pendingProposals: counts.pendingProposals,
    inboxDrafts: counts.inboxDrafts,
    staleTopics: counts.staleTopics,
    updatedInWindow: activity.recentCount,
  });

  const followUps = buildFollowUpQuestions({
    pendingProposals: counts.pendingProposals,
    inboxDrafts: counts.inboxDrafts,
    staleTopics: counts.staleTopics,
    updatedInWindow: activity.recentCount,
    pendingTopics: counts.pendingTopics,
  });

  return {
    state,
    dateLabel: dateLabel(now),
    verdict,
    actions,
    remainingActionKinds: remainingKinds,
    activity,
    followUps,
    brief: input.brief,
    indexTruncated: input.bundle.truncated.docs || input.bundle.truncated.syntheses,
  };
}

/**
 * 近 7 天的更新活动。
 *
 * 直接复用「最近更新」的同一条读模型 `listWikiUpdates`（日志 + 导航审计归并、
 * 标题按当前树解析）：微条计数、悬浮条目与更新面板因此天然同源，不另写一套扫描。
 * 窗口内一条都没有时降级查 `Document.updatedAt`——旧库或功能上线前写入的内容
 * 不会显示成「今天没变化」。
 */
async function loadActivity(
  ownerId: string,
  now: Date,
  context?: WikiUpdateContext,
): Promise<TodayActivity> {
  const since = now.getTime() - TODAY_ACTIVITY_DAYS * DAY_MS;
  const feed = await listWikiUpdates(ownerId, {
    since,
    limit: WIKI_UPDATE_SCAN_CAP,
    context,
  });
  if (feed.entries.length > 0) {
    const byLevel = { topic: 0, doc: 0, index: 0 };
    const entries: TodayActivityEntry[] = feed.entries.map((entry) => {
      byLevel[entry.level] += 1;
      return toActivityEntry(entry);
    });
    return toActivity(entries, byLevel, feed.truncated, "wiki_update", now);
  }
  const docs = await prisma.document.findMany({
    where: { ownerId, updatedAt: { gte: new Date(since) } },
    select: { updatedAt: true },
    take: WIKI_UPDATE_SCAN_CAP,
  });
  const legacy: TodayActivityEntry[] = docs.map((row, index) => ({
    id: `legacy:${index}`,
    level: "doc",
    title: "",
    kindLabel: "",
    summary: "",
    createdAt: row.updatedAt.getTime(),
  }));
  return toActivity(
    legacy,
    { topic: 0, doc: legacy.length, index: 0 },
    docs.length >= WIKI_UPDATE_SCAN_CAP,
    "document",
    now,
  );
}

/** 读模型条目 → 微条条目（标题 / 类型文案与更新面板同一份读模型）。 */
function toActivityEntry(entry: WikiUpdateEntry): TodayActivityEntry {
  return {
    id: entry.id,
    level: entry.level,
    title: entry.title,
    kindLabel: entry.kindLabel,
    summary: entry.summary,
    createdAt: entry.createdAt,
  };
}

function toActivity(
  entries: TodayActivityEntry[],
  byLevel: TodayActivity["byLevel"],
  truncated: boolean,
  source: TodayActivity["source"],
  now: Date,
): TodayActivity {
  const recentFrom = now.getTime() - BRIEF_WINDOW_DAYS * DAY_MS;
  return {
    recentCount: entries.filter((entry) => entry.createdAt >= recentFrom).length,
    days: buildActivityDays(entries, now),
    byLevel,
    truncated,
    source,
  };
}

/** 头部日期（固定 MM-DD；年不重复出现，标题里只有「今天」有意义）。 */
function dateLabel(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${month}-${day}`;
}
