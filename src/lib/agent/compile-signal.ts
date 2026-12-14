import { logEvent } from "@/lib/observability";
import { getAgentPrefs } from "@/lib/preferences/server";
import { evaluateDocMembership } from "@/lib/wiki/membership";
import { appendSourceDocIds } from "@/lib/wiki/sources";

import { enqueueCompileRequest } from "./compile-queue";

/**
 * L0 归属信号 → L1 自动编译入队（主题页编译一致性方案 §5.2–§5.4，B6）。
 *
 * 为什么放在 agent 层而不是 wiki/membership：
 *   判定（membership）是 wiki 的派生语义，入队与自动化档位是 Agent 的职责。
 *   写入点只需要调用 `notifyMembership()` 一行，分层方向保持 wiki ← agent。
 *
 * 行为（档位「自动整理」= propose）：
 *   1. 判定 + 一条 `wiki.membership` 日志（无论档位，可审计）；
 *   2. 唯一命中主题页 → **确定性并入**：只追加 `sourceDocIds`，不调模型；
 *   3. 多个主题并列 → 按标签合并入编译队列，由模型在提案里判断；
 *      新建主题页（`pending-cluster`）不入队，由用户在 UI 手动触发；
 *   4. **永不抛错**：失败只留痕，不阻塞文档写入。
 */

export type MembershipReason = "published" | "import" | "tags" | "proposal";

/** 写入点用的入口：判定 + 日志 +（自动整理档位）补来源或多候选入编译队列。 */
export async function evaluateMembershipSignal(
  ownerId: string,
  docId: string,
  reason: MembershipReason,
): Promise<void> {
  try {
    const decision = await evaluateDocMembership(ownerId, docId);
    if (!decision) return;
    logEvent("wiki.membership", { reason, docId, ...decision });

    // 只有「自动整理」档位才写数据：关闭 = 连提示也不派生，只提示 = 只显示不动手。
    const prefs = await getAgentPrefs(ownerId);
    if (prefs.autoCompile !== "propose") return;

    // 唯一命中：直接补来源声明。来源是元数据不是正文，低风险；
    // 不调模型也不产提案，避免「本该直接归位」的文档停在待并入里等签收。
    if (decision.action === "merge-suggested") {
      const result = await appendSourceDocIds(ownerId, decision.topicId, [docId]);
      logEvent("wiki.merge.auto", {
        reason,
        docId,
        topicId: decision.topicId,
        added: result.added,
      });
      return;
    }

    // 多个主题并列：交给编译判断该并进哪个。
    // `pending-cluster`（新建主题页）改为用户在「生成主题」处手动触发——
    // 新建会产出新内容，门槛只有 3 篇同标签，全自动容易产噪音。
    // `already-covered` / `unfiled` 不需要任何编译动作，不烧 token。
    if (decision.action !== "ambiguous") return;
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
