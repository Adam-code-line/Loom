import { BRIEF_WINDOW_DAYS } from "@/lib/agent/brief-gate";
import { prisma } from "@/lib/db";
import { loadWikiIssues } from "@/lib/wiki/issues";
import { countTopicsByStatus } from "@/lib/wiki/navigation";
import type { KnowledgeBadges, TopicIndexBundle } from "@/lib/wiki/load";
import type { TopicStatus } from "@/lib/wiki/topics";

import {
  buildActivityDays,
  buildFollowUpQuestions,
  buildTodayActions,
  buildTodayVerdict,
  resolveTodayState,
  TODAY_ACTIVITY_DAYS,
  type TodayAction,
  type TodayActivityDay,
  type TodayState,
  type TodayVerdict,
} from "./digest-pure";

export {
  TODAY_ACTION_LIMIT,
  TODAY_ACTIVITY_DAYS,
  TODAY_FOLLOW_UP_LIMIT,
  TODAY_STATE_BADGE,
  type TodayAction,
  type TodayActionKind,
  type TodayActivityDay,
  type TodayState,
} from "./digest-pure";

/**
 * 今日上下文的读模型（docs/04-知识区与Wiki/今日上下文重构方案.md §5.3）。
 *
 * 依赖方向：today（应用装配层）→ agent / wiki / documents，单向。
 * 首屏只新增 2 条轻查询（更新活动 + 体检问题计数），其余全部复用已加载的
 * `TopicIndex` 与 `loadKnowledgeBadges`——不在首页搬工作台的完整信号扫描。
 */

/** 活动扫描上限：只统计「变了多少处」，超过即标注为下界（§7.2-17）。 */
const ACTIVITY_SCAN_LIMIT = 500;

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
  /** 近 7 天每日更新处数（最左最早，最右今天）。 */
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
  now?: Date;
}

/** 装配今日上下文视图（RSC 调用一次）。 */
export async function loadTodayDigest(input: TodayDigestInput): Promise<TodayDigest> {
  const now = input.now ?? new Date();
  const { index } = input.bundle;

  const staleTopics = countTopicsByStatus(index.topics, "stale" satisfies TopicStatus);
  const [activity, issues] = await Promise.all([
    loadActivity(input.ownerId, now),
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
 * 主来源是 `WikiUpdate`（文档新增 / 编辑 / 主题编译都已记录）；窗口内一条都没有时
 * 降级查 `Document.updatedAt`——旧库或功能上线前写入的内容不会显示成「今天没变化」。
 */
async function loadActivity(ownerId: string, now: Date): Promise<TodayActivity> {
  const since = new Date(now.getTime() - TODAY_ACTIVITY_DAYS * DAY_MS);
  const rows = await prisma.wikiUpdate.findMany({
    where: { ownerId, createdAt: { gte: since } },
    orderBy: { createdAt: "desc" },
    take: ACTIVITY_SCAN_LIMIT,
    select: { createdAt: true, level: true },
  });
  if (rows.length > 0) {
    const byLevel = { topic: 0, doc: 0, index: 0 };
    for (const row of rows) {
      if (row.level === "topic") byLevel.topic += 1;
      else if (row.level === "index") byLevel.index += 1;
      else byLevel.doc += 1;
    }
    return toActivity(
      rows.map((row) => row.createdAt.getTime()),
      byLevel,
      rows.length >= ACTIVITY_SCAN_LIMIT,
      "wiki_update",
      now,
    );
  }
  const docs = await prisma.document.findMany({
    where: { ownerId, updatedAt: { gte: since } },
    select: { updatedAt: true },
    take: ACTIVITY_SCAN_LIMIT,
  });
  const timestamps = docs.map((row) => row.updatedAt.getTime());
  return toActivity(
    timestamps,
    { topic: 0, doc: timestamps.length, index: 0 },
    docs.length >= ACTIVITY_SCAN_LIMIT,
    "document",
    now,
  );
}

function toActivity(
  timestamps: number[],
  byLevel: TodayActivity["byLevel"],
  truncated: boolean,
  source: TodayActivity["source"],
  now: Date,
): TodayActivity {
  const recentFrom = now.getTime() - BRIEF_WINDOW_DAYS * DAY_MS;
  return {
    recentCount: timestamps.filter((timestamp) => timestamp >= recentFrom).length,
    days: buildActivityDays(timestamps, now),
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
