import { TASK_DEFINITIONS } from "./definitions";
import type { TaskKind } from "./types";

/**
 * 后台任务的"结果化"文案：把技术摘要换成用户能感知的产出。
 *
 * 任务完成时最重要的不是"跑了多少步"，而是"我得到了什么、去哪看"。
 * 这里按 kind + 状态给出一句人话结果 + 一个主行动（报告 / 简报 / 主题页 / 签收）。
 * 文案本体在 `TaskDefinition.resultCopy`（定义注册表唯一来源），本文件只做状态分派。
 * 纯函数，服务端组件与详情页共用，不碰 DB。
 */

export interface TaskResultView {
  /** 一句话结果，直接显示在任务行/详情页。 */
  text: string;
  /** 主行动链接：产出的文档 / 待签收区 / 任务详情。 */
  href: string;
  /** 主行动文案。 */
  cta: string;
}

/**
 * 「完成但没有产出」判定（主流程审查 M14）：done 且无落库产出、无待签收提案。
 *
 * 这类任务不该按成功展示——任务台给「已完成 · 无产出」文案、中性状态点
 * 与重跑入口，而不是复述一句「XX 已完成」。
 */
export function taskHasNoOutput(input: {
  status: string;
  pendingProposals: number;
  deliverableDocId: string | null;
}): boolean {
  return (
    input.status === "done" &&
    input.pendingProposals === 0 &&
    input.deliverableDocId === null
  );
}

/**
 * 只对「已完成 / 待签收」给出结果视图；排队、运行、失败、取消、过期的语气
 * 由各自的状态与错误信息表达，不在这里硬凑。
 */
export function describeTaskResult(input: {
  kind: TaskKind;
  status: string;
  taskId: string;
  pendingProposals: number;
  deliverableDocId: string | null;
  partialReason?: string | null;
}): TaskResultView | null {
  if (input.status !== "done" && input.status !== "awaiting_review") return null;

  const copy = TASK_DEFINITIONS[input.kind]?.resultCopy ?? TASK_DEFINITIONS.custom.resultCopy;
  const baseText = input.status === "awaiting_review" ? copy.pending : copy.done;
  // 部分完成：结果文案明确标注，不把预算耗尽收尾误读为完整完成（方案 §4.3）。
  const text = input.partialReason ? `${baseText}（部分完成）` : baseText;

  // 1. 已落库的产出 → 直接打开文档（体检报告 / 主题页 / 简报）。
  if (input.deliverableDocId) {
    return { text, href: `/docs/${input.deliverableDocId}`, cta: copy.docCta };
  }
  // 2. 还没签收 → 去任务详情签收。
  if (input.pendingProposals > 0) {
    return { text, href: `/tasks/${input.taskId}#review`, cta: "去签收" };
  }
  // 3. 完成但没有任何产出 → 如实说，不冒充成功（M14）；重跑入口由任务台给。
  if (taskHasNoOutput(input)) {
    return { text: "已完成 · 无产出", href: `/tasks/${input.taskId}`, cta: "查看详情" };
  }
  // 4. 没有可打开的产出 → 到详情看过程与提案记录。
  return { text, href: `/tasks/${input.taskId}`, cta: "查看详情" };
}
