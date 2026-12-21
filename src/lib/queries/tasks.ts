/**
 * 任务台卡片取数的 queryKey 与客户端取数函数（供对话右栏「上下文」Tab 用）。
 *
 * 这个模块**不能 import prisma**——它会被客户端组件引用。
 * 服务端读模型在 `lib/agent/work-overview.ts`（loadTaskBoardCards），
 * API 是 `GET /api/agent/tasks`，与任务台同一口径。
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
