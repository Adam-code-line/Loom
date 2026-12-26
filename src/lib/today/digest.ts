import { BRIEF_WINDOW_DAYS } from "@/lib/agent/brief-gate";
import { prisma } from "@/lib/db";
import { countTopicsByStatus } from "@/lib/wiki/navigation";
import type { KnowledgeBadges, TopicIndexBundle } from "@/lib/wiki/load";
import type { TopicStatus } from "@/lib/wiki/topics";

import {
  buildTodayActions,
  buildTodayVerdict,
  resolveTodayState,
  type TodayAction,
  type TodayState,
  type TodayVerdict,
} from "./digest-pure";

export {
  TODAY_ACTION_LIMIT,
  TODAY_STATE_BADGE,
  type TodayAction,
  type TodayActionKind,
  type TodayState,
} from "./digest-pure";

/**
 * 今日上下文的读模型（docs/04-知识区与Wiki/今日上下文重构方案.md §5.3）。
 *
 * 依赖方向：today（应用装配层）→ agent / wiki / documents，单向。
 * 首屏只新增 1 条轻查询（更新日志活动量），其余全部复用已加载的
 * `TopicIndex` 与 `loadKnowledgeBadges`——不在首页搬工作台的完整信号扫描。
 */

/** 活动扫描上限：只统计「变了多少处」，超过即标注为下界（§7.2-17）。 */
const ACTIVITY_SCAN_LIMIT = 500;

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

/** 窗口内的更新活动（7 日微条在 P2 扩展为按天桶）。 */
export interface TodayActivity {
  /** 窗口内的更新处数；`truncated` 为真时只是下界。 */
  count: number;
  windowDays: number;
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
  const activity = await loadActivity(input.ownerId, now);

  const counts = {
    pendingProposals: input.badges.pendingProposals,
    inboxDrafts: input.badges.inboxDrafts,
    staleTopics,
    wikiIssues: 0, // P2 接体检问题
    pendingTopics: index.stats.pendingCount,
  };
  const { actions, remainingKinds } = buildTodayActions(counts);

  const state = resolveTodayState({
    inFlight: input.brief.state === "active",
    totalDocs: index.stats.totalDocs,
    updatedInWindow: activity.count,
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
    updatedInWindow: activity.count,
  });

  return {
    state,
    dateLabel: dateLabel(now),
    verdict,
    actions,
    remainingActionKinds: remainingKinds,
    activity,
    brief: input.brief,
    indexTruncated: input.bundle.truncated.docs || input.bundle.truncated.syntheses,
  };
}

/**
 * 窗口内的更新活动。
 *
 * 主来源是 `WikiUpdate`（文档新增 / 编辑 / 主题编译都已记录）；窗口内一条都没有时
 * 降级查 `Document.updatedAt`——旧库或功能上线前写入的内容不会显示成「今天没变化」。
 */
async function loadActivity(ownerId: string, now: Date): Promise<TodayActivity> {
  const windowDays = BRIEF_WINDOW_DAYS;
  const since = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
  const rows = await prisma.wikiUpdate.findMany({
    where: { ownerId, createdAt: { gte: since } },
    orderBy: { createdAt: "desc" },
    take: ACTIVITY_SCAN_LIMIT,
    select: { createdAt: true },
  });
  if (rows.length > 0) {
    return {
      count: rows.length,
      windowDays,
      truncated: rows.length >= ACTIVITY_SCAN_LIMIT,
      source: "wiki_update",
    };
  }
  const docs = await prisma.document.count({
    where: { ownerId, updatedAt: { gte: since } },
  });
  return { count: docs, windowDays, truncated: false, source: "document" };
}

/** 头部日期（固定 MM-DD；年不重复出现，标题里只有「今天」有意义）。 */
function dateLabel(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${month}-${day}`;
}
