import type { RejectReason } from "./types";

/**
 * 提案签收 / 拒绝的客户端调用（任务台、对话任务卡、对话右栏提案面板共用）。
 *
 * 只做 HTTP 与结果归一：请求形状、stale 的合法性与文案由调用方决定。
 * `stale` 不是错误——目标文档被删 / 撤权 / 目录没了，是提案的正常结局。
 */

export interface ProposalEdits {
  /** 就地编辑后的标题（不传 = 沿提案）。 */
  title?: string;
  /** 就地编辑后的正文（不传 = 沿提案）。 */
  content?: string;
}

export interface AcceptProposalResult {
  /** accepted | stale（服务端可能再给别的终态，UI 按"已处理"收尾）。 */
  status: string;
}

export async function acceptProposal(
  id: string,
  edits?: ProposalEdits,
): Promise<AcceptProposalResult> {
  const hasEdits = edits?.title !== undefined || edits?.content !== undefined;
  const res = await fetch(`/api/agent/proposals/${id}/accept`, {
    method: "POST",
    headers: hasEdits ? { "content-type": "application/json" } : undefined,
    body: hasEdits ? JSON.stringify(edits) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; status?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return { status: data.status ?? "accepted" };
}

export async function rejectProposal(id: string, reason?: RejectReason): Promise<void> {
  const res = await fetch(`/api/agent/proposals/${id}/reject`, {
    method: "POST",
    headers: reason ? { "content-type": "application/json" } : undefined,
    body: reason ? JSON.stringify({ reason }) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
}

export interface BatchAcceptResult {
  id: string;
  status: string;
}

/** 批量签收（低风险建议一次接受）；返回每条的处理结果。 */
export async function acceptProposalsBatch(ids: readonly string[]): Promise<BatchAcceptResult[]> {
  const res = await fetch("/api/agent/proposals/batch-accept", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    results?: BatchAcceptResult[];
  };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data.results ?? [];
}
