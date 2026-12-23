import {
  KIND_LABELS,
  outputDeliverableDocId,
  outputPartialReason,
  parseBudget,
  parseJsonObject,
  type TaskKind,
  type TaskStats,
} from "./types";

/**
 * 任务台读模型的纯映射层（工作台与对话右栏共用）。
 *
 * 原始行由 `loadTaskBoard`（DB）给出；这里把预算 / 输出统计 / 提案计数 /
 * 交付文档统一映射成 UI 卡片字段，避免任务台和对话右栏各自解析一遍 JSON。
 */

export interface TaskBoardTask {
  id: string;
  kind: string;
  status: string;
  goal: string;
  budget: string | null;
  output: string | null;
  error: string | null;
  /** 非空 = 该任务已被这条新任务重跑取代（保留原终态，仅作历史展示）。 */
  supersededByTaskId: string | null;
  createdAt: Date;
}

export interface TaskBoard {
  /** 活跃任务：在跑 + 待签收 + 失败待处理，按创建时间倒序，独立于历史限量。 */
  active: TaskBoardTask[];
  /** 最近已收尾任务（done / canceled / expired），仅用于回看。 */
  recent: TaskBoardTask[];
  /** 排队 + 运行的全量计数，不从有限量的 active 数组推导。 */
  inFlightCount: number;
  /** 是否因为上限被截断；UI 必须诚实标注，不能把数组长度当总数。 */
  truncated: { active: boolean; recent: boolean };
}

export interface TaskBoardLimits {
  active: number;
  recent: number;
}

export const DEFAULT_TASK_BOARD_LIMITS: TaskBoardLimits = { active: 200, recent: 30 };

export interface TaskBoardCard {
  id: string;
  kind: string;
  kindLabel: string;
  status: string;
  goal: string;
  createdAt: number;
  error: string | null;
  /** 非空 = 该任务已被重跑取代；UI 显示「已重试」且不再给重试入口。 */
  supersededByTaskId: string | null;
  summary: string | null;
  proposals: number;
  steps: number;
  stepLimit: number;
  tokens: number;
  ms: number;
  pendingProposals: number;
  /** 已签收提案落库的文档（体检报告 / 主题页 / 简报），用于"查看产出"。 */
  deliverableDocId: string | null;
  /** 非空 = 部分完成（预算 / 超时等收尾），UI 展示「部分完成」徽章。 */
  partialReason: string | null;
}

export interface TaskBoardCards {
  active: TaskBoardCard[];
  recent: TaskBoardCard[];
  inFlightCount: number;
  truncated: { active: boolean; recent: boolean };
}

export function buildTaskBoardCards(
  board: TaskBoard,
  extras: {
    pendingCountByTask?: Map<string, number>;
    deliverableByTask?: Map<string, string>;
  } = {},
): TaskBoardCards {
  const pendingCountByTask = extras.pendingCountByTask ?? new Map<string, number>();
  const deliverableByTask = extras.deliverableByTask ?? new Map<string, string>();

  const toCard = (task: TaskBoardTask): TaskBoardCard => {
    const kind = task.kind as TaskKind;
    const budget = parseBudget(task.budget, kind);
    const output = parseJsonObject(task.output);
    const stats = (output.stats ?? {}) as Partial<TaskStats>;
    return {
      id: task.id,
      kind: task.kind,
      kindLabel: KIND_LABELS[kind] ?? task.kind,
      status: task.status,
      goal: task.goal,
      createdAt: task.createdAt.getTime(),
      error: task.error,
      supersededByTaskId: task.supersededByTaskId,
      summary: typeof output.summary === "string" ? output.summary : null,
      proposals: typeof output.proposals === "number" ? output.proposals : 0,
      steps: stats.steps ?? 0,
      stepLimit: budget.maxSteps,
      tokens: stats.tokens ?? 0,
      ms: stats.ms ?? 0,
      pendingProposals: pendingCountByTask.get(task.id) ?? 0,
      // 自动入库的报告直接记在任务 output 里（无提案），优先于已签收提案的兜底。
      deliverableDocId: outputDeliverableDocId(output) ?? deliverableByTask.get(task.id) ?? null,
      partialReason: outputPartialReason(output),
    };
  };

  return {
    active: board.active.map(toCard),
    recent: board.recent.map(toCard),
    inFlightCount: board.inFlightCount,
    truncated: board.truncated,
  };
}
