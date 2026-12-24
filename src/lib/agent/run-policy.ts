import { computeBudgetState, type BudgetState } from "./budget";
import type { ReadPolicy, RunLedger } from "./run-context";
import type { TaskBudget, TaskStats } from "./types";

/**
 * 任务运行策略（评估 P1-3 / 批 2）：预算水位判定、收尾切换与读门控。
 *
 * 从 runner.ts 抽出，runner 只做编排（消息循环 / 工具分派 / 裁剪）；
 * 纯决策部分留在本文件，verify 可直测。
 */

/** 连续多少步"既没调工具也没收尾"就提前终止（防模型空转烧预算）。 */
export const IDLE_LIMIT = 3;

export type BudgetAnnouncement = "ok" | "warn" | "wrapup";

export interface BudgetAnnouncementPlan {
  level: "warn" | "wrapup";
  state: BudgetState;
  /** 是否第一次进入该水位（日志只打一次）。 */
  firstTime: boolean;
  /** 进入 wrapup：工具层拒绝 read_doc mode=full。 */
  wrapUp: boolean;
}

export interface BudgetStepPlan {
  /** 已耗尽：调用方直接 finalize("budget_tokens")。 */
  exhausted: boolean;
  state: BudgetState;
  announcement?: BudgetAnnouncementPlan;
}

/**
 * 调用模型之前判定水位的纯决策：
 *   - exhausted → 交给 finalize；
 *   - warn 首次 → 注入一次提示并打 agent.budget.warn；
 *   - wrapup 首次 → 注入提示、打 agent.budget.soft_limit、打开 ledger.wrapUp。
 */
export function planBudgetStep(
  stats: TaskStats,
  budget: TaskBudget,
  announced: BudgetAnnouncement,
): BudgetStepPlan {
  const state = computeBudgetState(stats, budget);
  if (state.level === "exhausted") {
    return { exhausted: true, state };
  }
  if (state.level === "warn" && announced === "ok") {
    return {
      exhausted: false,
      state,
      announcement: { level: "warn", state, firstTime: true, wrapUp: false },
    };
  }
  if (state.level === "wrapup" && announced !== "wrapup") {
    return {
      exhausted: false,
      state,
      announcement: { level: "wrapup", state, firstTime: true, wrapUp: true },
    };
  }
  return { exhausted: false, state };
}

/** 读类工具的预算门控：wrap-up 阶段禁止全文读取（read 工具只依赖这个接口）。 */
export function createReadPolicy(ledger: RunLedger): ReadPolicy {
  return {
    canFullRead: () => !ledger.wrapUp,
  };
}
