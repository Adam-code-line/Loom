import { logEvent } from "@/lib/observability";
import { getAgentPrefs } from "@/lib/preferences/server";
import { evaluateDocMembership } from "@/lib/wiki/membership";

import { enqueueCompileRequest } from "./compile-queue";

/**
 * L0 归属信号 → L1 自动编译入队（主题页编译一致性方案 §5.2–§5.4，B6）。
 *
 * 为什么放在 agent 层而不是 wiki/membership：
 *   判定（membership）是 wiki 的派生语义，入队与自动化档位是 Agent 的职责。
 *   写入点只需要调用 `notifyMembership()` 一行，分层方向保持 wiki ← agent。
 *
 * 行为：
 *   1. 判定 + 一条 `wiki.membership` 日志（无论档位，可审计）；
 *   2. 档位为 propose 且结论是「并入」类时，按标签合并入编译队列；
 *      新建主题页（`pending-cluster`）不入队，由用户在 UI 手动触发；
 *   3. **永不抛错**：失败只留痕，不阻塞文档写入。
 */

export type MembershipReason = "published" | "import" | "tags" | "proposal";

/** 写入点用的入口：判定 + 日志 +（档位允许时）合并入编译队列。 */
export async function evaluateMembershipSignal(
  ownerId: string,
  docId: string,
  reason: MembershipReason,
): Promise<void> {
  try {
    const decision = await evaluateDocMembership(ownerId, docId);
    if (!decision) return;
    logEvent("wiki.membership", { reason, docId, ...decision });

    // 只有「并入」类动作进自动队列：文档已存在，补来源声明风险低。
    // `pending-cluster`（新建主题页）改为用户在「生成主题」处手动触发——
    // 新建会产出新内容，门槛只有 3 篇同标签，全自动容易产噪音。
    // `already-covered` / `unfiled` 不需要任何编译动作，不烧 token。
    if (decision.action !== "merge-suggested" && decision.action !== "ambiguous") {
      return;
    }
    const prefs = await getAgentPrefs(ownerId);
    if (prefs.autoCompile !== "propose") return;
    await enqueueCompileRequest({
      ownerId,
      tag: decision.tag,
      reason: decision.action,
      docIds: [docId],
    });
  } catch (e) {
    logEvent("wiki.membership", {
      reason,
      docId,
      outcome: "error",
      message: e instanceof Error ? e.message.slice(0, 200) : String(e),
    });
  }
}

/** fire-and-forget：调用点不 await（文档写入不被归属判定拖慢）。 */
export function notifyMembership(
  ownerId: string,
  docId: string,
  reason: MembershipReason,
): void {
  void evaluateMembershipSignal(ownerId, docId, reason);
}
