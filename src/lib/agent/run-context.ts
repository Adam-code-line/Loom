import { emptyFullReadBudget, type FullReadBudget } from "./context";
import type { TaskBudget, TaskKind, TaskScope } from "./types";

/**
 * 任务运行上下文与可变账本（评估 P1-3 / 批 2）。
 *
 * 此前工具层直接持有 `AgentRunState`（finish / deliverable / wrapUp / readBudget
 * 混在一起），read_doc 直接读 `state.wrapUp` 与 `state.readBudget`，预算策略与
 * 工具实现互相知道对方细节。现在拆成：
 *   - `RunContext`：只读的任务身份 / 目标 / 作用域 / 预算（工具和策略都只读它）；
 *   - `RunLedger`：一次运行的可变账本（全文读取账本、交付物、收尾信息、wrapUp 标记），
 *     由策略（run-policy）与工具通过明确字段写入；
 *   - `ReadPolicy`：read 工具唯一依赖的接口（`canFullRead()`），不读预算开关字段。
 */

/** 工具工厂只需要的最小任务身份（服务端绑定，模型不可自报）。 */
export interface ToolTask {
  id: string;
  ownerId: string;
  kind: TaskKind;
  /**
   * 任务作用域（批 5 A8）：读面工具在**执行层**按它过滤可读文档，
   * 不靠提示词自觉。缺省 = 不收窄（与 precompute 的默认范围一致）。
   */
  scope?: TaskScope;
}

/** 一次任务运行的只读上下文。 */
export interface RunContext extends ToolTask {
  goal: string;
  providerId: string;
  modelId: string;
  scope: TaskScope;
  budget: TaskBudget;
}

/** 读类工具的预算门控接口：只暴露现在能否全文读取。 */
export interface ReadPolicy {
  canFullRead(): boolean;
}

/** 一次运行的可变账本。 */
export interface RunLedger {
  /** finish_task 写入的收尾信息；runner 据此终结任务。 */
  finish?: { summary: string; proposalIds: string[] };
  /** 本次任务自动入库的固定报告（体检报告 / 简报）：结算与任务输出共用。 */
  deliverable?: { docId: string; title: string };
  /** 预算进入 wrap-up 收尾阶段：由 run-policy 写入，读工具通过 ReadPolicy 感知。 */
  wrapUp: boolean;
  /** 全文读取账本（方案 §4.5 第一层）：同任务去重区间 + 篇数 / 字符配额。 */
  readBudget: FullReadBudget;
}

export function createRunLedger(): RunLedger {
  return { wrapUp: false, readBudget: emptyFullReadBudget() };
}
