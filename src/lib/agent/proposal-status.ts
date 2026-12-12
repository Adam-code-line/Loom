import { PROPOSAL_STATUSES, type ProposalStatus } from "./types";

/**
 * 提案状态的**唯一来源**。
 *
 * 与任务状态（`task-status.ts`）同一套约定：页面 / 组件不再各自维护
 * `Record<string, string>` 文案表，也不在多处手写 `["stale", "superseded"]`
 * 这类状态集合——新增状态时 `Record<ProposalStatus, …>` 会编译报错，
 * 「已决 / 失效」分组只在这里定义，未知历史状态集中降级。
 */
export type ProposalStatusGroup = "pending" | "decided" | "expired";

export interface ProposalStatusMeta {
  label: string;
  /** pending = 待签收；decided = 已接受 / 已拒绝；expired = 失效 / 被取代。 */
  group: ProposalStatusGroup;
  /** 终态：不再需要用户在待签收区处理。 */
  terminal: boolean;
  /** 需要用户动手（签收，或失效后重跑）。 */
  actionable: boolean;
}

export const PROPOSAL_STATUS_META: Record<ProposalStatus, ProposalStatusMeta> = {
  pending: { label: "待签收", group: "pending", terminal: false, actionable: true },
  accepted: { label: "已接受", group: "decided", terminal: true, actionable: false },
  rejected: { label: "已拒绝", group: "decided", terminal: true, actionable: false },
  stale: { label: "已失效", group: "expired", terminal: true, actionable: true },
  superseded: { label: "已被取代", group: "expired", terminal: true, actionable: false },
};

/** 未知历史状态的统一降级：不当作待签收，文案保守。 */
const UNKNOWN_PROPOSAL_STATUS: ProposalStatusMeta = {
  label: "已处理",
  group: "decided",
  terminal: true,
  actionable: false,
};

export function isProposalStatus(value: string | null | undefined): value is ProposalStatus {
  return (PROPOSAL_STATUSES as readonly string[]).includes(value ?? "");
}

export function proposalStatusMeta(value: string | null | undefined): ProposalStatusMeta {
  return isProposalStatus(value) ? PROPOSAL_STATUS_META[value] : UNKNOWN_PROPOSAL_STATUS;
}

/** 已决：已接受 + 已拒绝（签收率分母、任务详情「已处理」区）。 */
export const DECIDED_PROPOSAL_STATUSES: readonly ProposalStatus[] = PROPOSAL_STATUSES.filter(
  (status) => PROPOSAL_STATUS_META[status].group === "decided",
);

/**
 * 失效可清理：stale + superseded（清理巡检删除、任务详情失效区）。
 * 注意：`metrics.ts` 的失效率分子只取 stale（superseded 不算失效），
 * 那是度量口径，与此处的「可清理集合」是两个概念，不要混用。
 */
export const STALE_PROPOSAL_STATUSES: readonly ProposalStatus[] = PROPOSAL_STATUSES.filter(
  (status) => PROPOSAL_STATUS_META[status].group === "expired",
);
