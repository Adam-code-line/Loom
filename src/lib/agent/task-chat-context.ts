import { proposalStatusMeta } from "./proposal-status";
import { taskStatusMeta } from "./task-status";
import {
  KIND_LABELS,
  PROPOSAL_KIND_LABELS,
  type ProposalKind,
  type TaskKind,
} from "./types";

/**
 * 任务会话上下文（任务对话收敛方案 P3）。
 *
 * 纯字符串装配：把本会话最近几条任务与提案**摘要**拼成一节注入 system，
 * 让模型回答"这条提案什么意思 / 为什么"或按修改后的要求再派发跟进任务。
 *
 * 口径：
 *   - 只给 id / 类型 / 状态 / 摘要 / 理由，不注入提案正文（避免上下文膨胀）；
 *   - 任务与提案条数有上限，理由做截断；
 *   - 明确写死：签收 / 拒绝只能由用户界面操作，模型不代签。
 */

export const TASK_CHAT_CONTEXT_HEADER = "【本会话后台任务】";
export const MAX_CONTEXT_TASKS = 3;
export const MAX_CONTEXT_PROPOSALS_PER_TASK = 6;

export interface TaskChatProposalRow {
  id: string;
  kind: string;
  status: string;
  rationale: string;
  createdAt: number;
}

export interface TaskChatRow {
  id: string;
  kind: string;
  goal: string;
  status: string;
  summary: string | null;
  createdAt: number;
  proposals: readonly TaskChatProposalRow[];
}

function clip(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (oneLine.length <= max) return oneLine;
  return `${oneLine.slice(0, max - 1)}…`;
}

function taskKindLabel(kind: string): string {
  return KIND_LABELS[kind as TaskKind] ?? kind;
}

function proposalKindLabel(kind: string): string {
  return PROPOSAL_KIND_LABELS[kind as ProposalKind] ?? kind;
}

function shortId(id: string): string {
  return id.slice(0, 8);
}

function sortProposals(rows: readonly TaskChatProposalRow[]): TaskChatProposalRow[] {
  return [...rows].sort((a, b) => {
    const aPending = proposalStatusMeta(a.status).group === "pending" ? 1 : 0;
    const bPending = proposalStatusMeta(b.status).group === "pending" ? 1 : 0;
    if (aPending !== bPending) return bPending - aPending;
    return b.createdAt - a.createdAt;
  });
}

/** 没有任何任务时返回 null（不注入空节）。 */
export function buildTaskConversationContext(
  tasks: readonly TaskChatRow[],
): string | null {
  if (tasks.length === 0) return null;

  const picked = [...tasks]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_CONTEXT_TASKS);

  const lines: string[] = [
    TASK_CHAT_CONTEXT_HEADER,
    "以下事实来自本会话已派发的后台任务，仅据实回答；不要编造未列出的提案或结果。",
  ];

  for (const task of picked) {
    lines.push(
      `- 任务 #${shortId(task.id)}「${taskKindLabel(task.kind)}」· ${taskStatusMeta(task.status).label} · 目标：${clip(task.goal, 120)}`,
    );
    if (task.summary?.trim()) {
      lines.push(`  结果摘要：${clip(task.summary, 200)}`);
    }

    const proposals = sortProposals(task.proposals);
    if (proposals.length === 0) {
      lines.push("  提案：无");
      continue;
    }
    const pendingCount = task.proposals.filter(
      (proposal) => proposalStatusMeta(proposal.status).group === "pending",
    ).length;
    const shown = proposals.slice(0, MAX_CONTEXT_PROPOSALS_PER_TASK);
    lines.push(
      `  提案（待签收 ${pendingCount} / 共 ${proposals.length} 条，列前 ${shown.length} 条）：`,
    );
    for (const proposal of shown) {
      lines.push(
        `    - #${shortId(proposal.id)} [${proposalKindLabel(proposal.kind)} · ${proposalStatusMeta(proposal.status).label}] ${clip(proposal.rationale, 90)}`,
      );
    }
  }

  lines.push(
    "规则：回答提案含义 / 原因时只依据以上摘要；提案的签收与拒绝只能由用户在界面操作，你不能代签或声称已签收；",
    "用户修改要求时可再调用 dispatch_task 生成本会话的跟进任务（旧任务的提案不自动作废）；范围不清楚先追问。",
  );

  return lines.join("\n");
}
