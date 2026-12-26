import type { QueryClient } from "@tanstack/react-query";

import type { PendingProposalView } from "@/components/tasks/ProposalReview";
import type { ConversationChangeView } from "@/lib/agent/conversation-changes.server";
import { conversationsRootKey } from "./conversation";

/**
 * 任务取数的 queryKey 与客户端取数函数（对话右栏「上下文」Tab 与对话任务卡共用）。
 *
 * 这个模块**不能 import prisma**——它会被客户端组件引用。
 * 服务端读模型在 `lib/agent/work-overview.ts`（loadTaskBoardCards），
 * API 是 `GET /api/agent/tasks`，与工作台同一口径。
 */

export interface TaskBoardCard {
  id: string;
  kind: string;
  kindLabel: string;
  status: string;
  goal: string;
  createdAt: number;
  error: string | null;
  summary: string | null;
  proposals: number;
  steps: number;
  stepLimit: number;
  tokens: number;
  ms: number;
  pendingProposals: number;
  deliverableDocId: string | null;
  /** 非空 = 部分完成（预算 / 超时等收尾）。 */
  partialReason: string | null;
}

export interface TaskBoardCards {
  active: TaskBoardCard[];
  recent: TaskBoardCard[];
  inFlightCount: number;
  truncated: { active: boolean; recent: boolean };
}

/** 任务台卡片缓存粒度 = 当前用户的任务台快照（与通知中心同源刷新）。 */
export function taskBoardKey(): readonly ["agent", "tasks", "board"] {
  return ["agent", "tasks", "board"] as const;
}

export async function fetchTaskBoard(signal?: AbortSignal): Promise<TaskBoardCards> {
  const res = await fetch("/api/agent/tasks", { signal, cache: "no-store" });
  if (!res.ok) {
    throw new Error("任务进度加载失败");
  }
  const data = (await res.json()) as { board?: TaskBoardCards };
  if (!data.board) throw new Error("任务进度加载失败");
  return data.board;
}

/** 任务事件（步骤时间线一行）：只含序号、类型与动作摘要。 */
export interface TaskLiveEvent {
  ordinal: number;
  type: string;
  summary: string;
}

/** 对话任务卡轻量状态（`GET /api/agent/tasks/[id]/status`）。 */
export interface TaskLiveStatus {
  id: string;
  kind: string;
  goal: string;
  status: string;
  error: string | null;
  summary: string | null;
  /** 自动入库的固定报告文档 id（体检报告 / 今日上下文），用于卡片「查看报告」。 */
  deliverableDocId: string | null;
  /** 非空 = 部分完成（预算 / 超时等收尾）。 */
  partialReason: string | null;
  /** 非空 = 已被重跑取代，卡片指向新任务。 */
  supersededByTaskId: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  proposals: { total: number; pending: number };
  events: TaskLiveEvent[];
}

export function taskStatusKey(taskId: string) {
  return ["agent", "task", taskId, "status"] as const;
}

export function taskProposalsKey(taskId: string) {
  return ["agent", "task", taskId, "proposals"] as const;
}

/**
 * 会话全部待签收提案（对话右栏「产出 → 待签收」）。
 * 与任务卡的单任务提案区分开：一个会话可能派发过多个任务。
 */
export function conversationProposalsKey(conversationId: string) {
  return ["agent", "conversation", conversationId, "proposals"] as const;
}

/**
 * 会话改动记录（对话右栏「产出 → 本次改动」）。
 * 与新建产出分开取：产出走文档列表读模型，改动走提案的签收快照。
 */
export function conversationChangesKey(conversationId: string) {
  return ["agent", "conversation", conversationId, "changes"] as const;
}

/**
 * 任务状态变更后统一失效的缓存集合（所有入口共用一份，避免各处只刷新一半）：
 *   - 任务台 / 对话右栏「后台任务」；
 *   - 对话左栏会话摘要（含关联任务状态）；
 *   - 单个任务的状态与提案（对话任务卡；右栏签收后卡片也要立刻收掉那条提案）；
 *   - 对话右栏「产出 → 待签收」（签收 / 拒绝 / 新提案都要立刻反映）；
 *   - 对话右栏「产出 → 本次改动」（签收改已有文档的提案后，改动条目与 diff 要立刻出现）。
 */
export function invalidateTaskCaches(queryClient: QueryClient, taskId?: string): void {
  void queryClient.invalidateQueries({ queryKey: taskBoardKey() });
  void queryClient.invalidateQueries({ queryKey: conversationsRootKey });
  void queryClient.invalidateQueries({ queryKey: ["agent", "task"] });
  void queryClient.invalidateQueries({ queryKey: ["agent", "conversation"] });
  if (taskId) {
    void queryClient.invalidateQueries({ queryKey: taskStatusKey(taskId) });
  }
}

export async function fetchTaskStatus(
  taskId: string,
  signal?: AbortSignal,
): Promise<TaskLiveStatus> {
  const res = await fetch(`/api/agent/tasks/${taskId}/status`, {
    signal,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { task?: TaskLiveStatus };
  if (!data.task) throw new Error("任务状态加载失败");
  return data.task;
}

/** 任务待签收提案（按需拉取，不跟着状态轮询走）。 */
export async function fetchTaskProposals(
  taskId: string,
  signal?: AbortSignal,
): Promise<PendingProposalView[]> {
  const res = await fetch(`/api/agent/tasks/${taskId}/proposals`, {
    signal,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { proposals?: PendingProposalView[] };
  return data.proposals ?? [];
}

/** 会话全部待签收提案（右栏「产出 → 待签收」；可能来自会话里的多个任务）。 */
export async function fetchConversationProposals(
  conversationId: string,
  signal?: AbortSignal,
): Promise<PendingProposalView[]> {
  const res = await fetch(`/api/conversations/${conversationId}/proposals`, {
    signal,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { proposals?: PendingProposalView[] };
  return data.proposals ?? [];
}

/** 会话改动记录（右栏「产出 → 本次改动」；按文档聚合，diff 是签收时的快照）。 */
export async function fetchConversationChanges(
  conversationId: string,
  signal?: AbortSignal,
): Promise<ConversationChangeView[]> {
  const res = await fetch(`/api/conversations/${conversationId}/changes`, {
    signal,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { changes?: ConversationChangeView[] };
  return data.changes ?? [];
}
