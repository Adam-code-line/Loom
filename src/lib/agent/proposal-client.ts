import type { RejectReason } from "./types";

/**
 * 提案签收 / 拒绝的客户端调用（任务台、对话任务卡、对话右栏提案面板共用）。
 *
 * 只做 HTTP 与结果归一：请求形状、stale 的合法性与文案由调用方决定。
 * `stale` 不是错误——目标文档被删 / 撤权 / 目录没了，是提案的正常结局。
 * `conflict`（主题页同源）默认仍是错误（调用方 toast 提示即可）；任务台要
 * 「并入该页 / 仍然新建」两个出口时传 `returnConflict: true`，把它当结构结果拿回去。
 */

export interface ProposalEdits {
  /** 就地编辑后的标题（不传 = 沿提案）。 */
  title?: string;
  /** 就地编辑后的正文（不传 = 沿提案）。 */
  content?: string;
}

/** 409 同源主题页冲突的结构化载荷（`topic-guard.ts` 的 `toTopicConflictPayload`）。 */
export interface TopicConflictInfo {
  docId: string;
  title: string;
  inbox: boolean;
  similarity?: { jaccard: number; overlap: number; containment: number; titleScore: number };
  matchedBy?: "source" | "title";
}

export interface AcceptProposalResult {
  /** accepted | stale | conflict（服务端可能再给别的终态，UI 按"已处理"收尾）。 */
  status: string;
  /** 新建文档的 id（「并入该页」需要它把刚建好的页合并过去）。 */
  docId?: string;
  conflict?: TopicConflictInfo;
}

export interface AcceptProposalOptions {
  /** 人工显式「仍然新建」：越过同源主题页 409 的唯一出口。 */
  forceNewTopic?: boolean;
  /** 遇到 409 同源冲突时返回结构结果而不是抛错（任务台用来给两个出口）。 */
  returnConflict?: boolean;
}

export async function acceptProposal(
  id: string,
  edits?: ProposalEdits,
  options?: AcceptProposalOptions,
): Promise<AcceptProposalResult> {
  const payload: Record<string, unknown> = {};
  if (edits?.title !== undefined) payload.title = edits.title;
  if (edits?.content !== undefined) payload.content = edits.content;
  if (options?.forceNewTopic) payload.forceNewTopic = true;
  const body = Object.keys(payload).length > 0 ? JSON.stringify(payload) : undefined;

  const res = await fetch(`/api/agent/proposals/${id}/accept`, {
    method: "POST",
    headers: body ? { "content-type": "application/json" } : undefined,
    body,
  });
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    status?: string;
    docId?: string;
    conflict?: TopicConflictInfo;
  };
  if (res.status === 409 && data.conflict && options?.returnConflict) {
    return { status: "conflict", conflict: data.conflict };
  }
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return { status: data.status ?? "accepted", ...(data.docId ? { docId: data.docId } : {}) };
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

/**
 * 把刚签收的新主题页并进已存在的那篇（任务台 409 出口「并入该页」）。
 * 合并是正文变更，服务端只接受 owner；失败原样抛出由调用方提示。
 */
export async function mergeAcceptedTopic(fromDocId: string, intoDocId: string): Promise<void> {
  const res = await fetch("/api/wiki/topics/merge", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromDocId, intoDocId }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? "合并失败");
}
