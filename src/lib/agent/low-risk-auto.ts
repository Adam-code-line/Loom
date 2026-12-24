import { logEvent } from "@/lib/observability";
import { getAgentPrefs } from "@/lib/preferences/server";

import { applyMove, applyTagChange } from "./metadata-apply";
import { isLowRiskProposalKind } from "./proposal-defs";

/**
 * 低风险元数据自动生效的唯一策略入口（评估 P1-3 / 批 2）。
 *
 * 规则（提案简化方案 §3，L0）：
 *   - 只有 PROPOSAL_DEFS 里 risk=low 的类型（标签追加 / 移动目录 / 相关主题）
 *     才可能自动生效；这里目前承载可即时落库的 tag_suggestions / move；
 *   - 用户偏好 `autoApplyLowRisk` 关闭 → 返回 disabled，调用方照常产提案；
 *   - 生效必须打 `agent.proposal.auto_applied` 事件（只记结构与数量）；
 *   - 并发冲突（conflict）降级为提案，由人签收。
 *
 * 工具层只调用 `maybeAutoApplyLowRisk` 并按 outcome 组织回传文本，不再自己读
 * 偏好、直接调 metadata-apply 或重复写事件（此前 tools.ts 里写了两份）。
 */

export type TagAutoOutcome =
  | { status: "applied"; kind: "tag_suggestions"; docId: string; added: string[] }
  | { status: "no_change"; kind: "tag_suggestions"; docId: string }
  | { status: "doc_missing" }
  | { status: "conflict"; kind: "tag_suggestions" }
  | { status: "disabled" };

export type MoveAutoOutcome =
  | { status: "applied"; kind: "move"; docId: string; folderId: string | null }
  | { status: "doc_missing" }
  | { status: "folder_missing" }
  | { status: "conflict"; kind: "move" }
  | { status: "disabled" };

export type LowRiskAutoInput =
  | { ownerId: string; docId: string; kind: "tag_suggestions"; add: string[] }
  | { ownerId: string; docId: string; kind: "move"; folderId: string | null };

export type LowRiskAutoOutcome = TagAutoOutcome | MoveAutoOutcome;

export async function maybeAutoApplyLowRisk(input: {
  ownerId: string;
  docId: string;
  kind: "tag_suggestions";
  add: string[];
}): Promise<TagAutoOutcome>;
export async function maybeAutoApplyLowRisk(input: {
  ownerId: string;
  docId: string;
  kind: "move";
  folderId: string | null;
}): Promise<MoveAutoOutcome>;
export async function maybeAutoApplyLowRisk(
  input: LowRiskAutoInput,
): Promise<LowRiskAutoOutcome> {
  // 防误用：非低风险类型永远不自动生效（风险分档唯一来源 PROPOSAL_DEFS）。
  if (!isLowRiskProposalKind(input.kind)) {
    return input.kind === "move"
      ? { status: "disabled" }
      : { status: "disabled" };
  }
  const prefs = await getAgentPrefs(input.ownerId);
  if (!prefs.autoApplyLowRisk) return { status: "disabled" };

  if (input.kind === "tag_suggestions") {
    const outcome = await applyTagChange({
      ownerId: input.ownerId,
      docId: input.docId,
      add: input.add,
      mode: "auto",
    });
    if (outcome.status === "applied") {
      logEvent("agent.proposal.auto_applied", {
        kind: "tag_suggestions",
        docId: outcome.docId,
        added: outcome.added.length,
      });
      return {
        status: "applied",
        kind: "tag_suggestions",
        docId: outcome.docId,
        added: outcome.added,
      };
    }
    if (outcome.status === "no_change") {
      return { status: "no_change", kind: "tag_suggestions", docId: outcome.docId };
    }
    if (outcome.status === "doc_missing") return { status: "doc_missing" };
    // conflict（并发改了标签）：降级成提案让用户签收。
    return { status: "conflict", kind: "tag_suggestions" };
  }

  const outcome = await applyMove({
    ownerId: input.ownerId,
    docId: input.docId,
    folderId: input.folderId,
  });
  if (outcome.status === "applied") {
    logEvent("agent.proposal.auto_applied", {
      kind: "move",
      docId: outcome.docId,
      hasFolder: input.folderId !== null,
    });
    return {
      status: "applied",
      kind: "move",
      docId: outcome.docId,
      folderId: input.folderId,
    };
  }
  if (outcome.status === "doc_missing") return { status: "doc_missing" };
  if (outcome.status === "folder_missing") return { status: "folder_missing" };
  // conflict（自动路径基本不会走到）：降级成提案让用户签收。
  return { status: "conflict", kind: "move" };
}
