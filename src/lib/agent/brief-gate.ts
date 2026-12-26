import { prisma } from "@/lib/db";
import { formalDocWhere } from "@/lib/documents/taxonomy";
import { loadKnowledgeBadges } from "@/lib/wiki/load";

/**
 * 每日简报的成本闸（docs/04-知识区与Wiki/今日上下文重构方案.md §5.4 P0）。
 *
 * 问题：空库 / 无变化时定时派发仍会跑一次 Agent，产出一篇「今天没有新的上下文」
 * 还按 `autoFileReports` 入库成正式文档——既烧 token 又污染库。
 *
 * 本模块只回答一个问题：**这次定时派发值不值得跑模型**。判据纯确定性、不花 token：
 *   - 库还没建起来（正式文档 < COLD_START_MIN_DOCS）→ cold_start，不跑；
 *   - 窗口内无更新、无待签收、无收件箱草稿 → quiet，不跑；
 *   - 其余 → ok，跑。
 *
 * 只作用于 `trigger=schedule` 的定时派发；用户手动「生成今日上下文」永远不受限。
 * 与 `scheduler.ts` 的 `briefAvailableToday` 串联：那个防「今天重复」，这个防「今天空跑」。
 */

/** 简报变更窗口（天）：覆盖周末，周一也能看到周六日的变更。与 precompute 收敛为同一常量。 */
export const BRIEF_WINDOW_DAYS = 2;

/** 冷启动阈值：正式文档少于这个数视为「库还没建起来」，不跑模型。 */
export const COLD_START_MIN_DOCS = 3;

/** 成本闸判定结果：ok 才跑；其余原因只用于留痕与文案。 */
export type BriefGateReason = "ok" | "cold_start" | "quiet";

/** 判定结果（`input` 回带，便于事件里只记结构与计数、不记内容）。 */
export interface BriefGateDecision {
  run: boolean;
  reason: BriefGateReason;
}

/** 成本闸输入：全部是计数，不含任何正文。 */
export interface BriefGateInput {
  /** 正式文档总数（非草稿 / 非生成物 / 非画像）。 */
  totalDocs: number;
  /** 窗口内更新过的正式文档数。 */
  updatedInWindow: number;
  /** 待签收提案数。 */
  pendingProposals: number;
  /** 收件箱草稿数。 */
  inboxDrafts: number;
}

/**
 * 纯判据（`Record<Union, …>` 穷尽，新增原因必须编译报错）。
 *
 * 优先级上→下命中即停：cold_start > quiet > ok。
 * 冷启动先于「无变化」——新用户的库本来就没什么变化，用「今天没有变化」不合适。
 */
export function decideBriefGate(input: BriefGateInput): BriefGateDecision {
  if (input.totalDocs < COLD_START_MIN_DOCS) {
    return { run: false, reason: "cold_start" };
  }
  if (
    input.updatedInWindow === 0 &&
    input.pendingProposals === 0 &&
    input.inboxDrafts === 0
  ) {
    return { run: false, reason: "quiet" };
  }
  return { run: true, reason: "ok" };
}

/**
 * 轻查询 + 判据：给调度器直接调。
 *
 * 只发 2 个 count（正式文档总数 / 窗口内更新数）加上 `loadKnowledgeBadges`
 * 已有的 2 个 count，共 4 条轻查询——不搬工作台的完整信号扫描。
 */
export async function loadBriefGate(
  ownerId: string,
  now: Date = new Date(),
): Promise<BriefGateDecision> {
  const since = new Date(now.getTime() - BRIEF_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const [totalDocs, updatedInWindow, badges] = await Promise.all([
    prisma.document.count({ where: { ownerId, ...formalDocWhere() } }),
    prisma.document.count({
      where: { ownerId, ...formalDocWhere(), updatedAt: { gte: since } },
    }),
    loadKnowledgeBadges(ownerId),
  ]);
  return decideBriefGate({
    totalDocs,
    updatedInWindow,
    pendingProposals: badges.pendingProposals,
    inboxDrafts: badges.inboxDrafts,
  });
}
