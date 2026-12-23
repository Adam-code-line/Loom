import type { ChatMessage, ToolDefinition } from "@/lib/extensions/types";

import { estimateTokens } from "./budget";

/**
 * 任务上下文治理（docs/05-对话与Agent/Agent任务预算与上下文治理方案.md §4.5）。
 *
 * 两层确定性降耗（零 LLM 成本），纯函数模块可 verify 直测：
 *   1. 工具层：read_doc mode=full 同任务去重（按区间）+ 全文配额（篇数 / 字符数）；
 *   2. 步间裁剪：较早的 read_doc 全文工具结果替换为一行桩摘要，保留最近 K 条与基础前缀。
 *
 * 安全底线：基础前缀（system + 任务首条 user + 工具 schema）永远不裁剪；
 * 前缀本身已超水位时跳过裁剪并留痕，不许裁掉体检骨架 / 简报素材。
 */

/** 每任务最多完整读取的文档篇数。 */
export const MAX_FULL_READ_DOCS = 2;
/** 每任务完整读取的字符总配额。 */
export const MAX_FULL_READ_CHARS = 30_000;
/** 触发步间裁剪的上下文水位占比（相对于 maxContextTokens）。 */
export const CONTEXT_PRUNE_TRIGGER_RATIO = 0.6;
/** 始终保留最近 K 条全文读取结果（供 propose_edit 等后续动作使用）。 */
export const KEEP_RECENT_FULL_READS = 2;

export interface ReadRange {
  start: number;
  end: number;
}

export interface FullReadRecord {
  title: string;
  ranges: ReadRange[];
}

/** 单任务内的全文读取账本（挂在 AgentRunState，随任务生命周期存在）。 */
export interface FullReadBudget {
  docs: Record<string, FullReadRecord>;
  totalChars: number;
}

export function emptyFullReadBudget(): FullReadBudget {
  return { docs: {}, totalChars: 0 };
}

export type FullReadCheck =
  | { ok: true; offset: number; end: number; chars: number; next: FullReadBudget }
  | { ok: false; reason: "duplicate" | "doc_quota" | "char_quota"; text: string };

function mergeRanges(ranges: ReadRange[]): ReadRange[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const merged: ReadRange[] = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end) {
      last.end = Math.max(last.end, r.end);
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

function coveredChars(ranges: ReadRange[], start: number, end: number): number {
  let covered = 0;
  for (const r of ranges) {
    const s = Math.max(start, r.start);
    const e = Math.min(end, r.end);
    if (e > s) covered += e - s;
  }
  return covered;
}

function rangeCovered(ranges: ReadRange[], start: number, end: number): boolean {
  if (end <= start) return false;
  return ranges.some((r) => r.start <= start && r.end >= end);
}

/**
 * 判断一次 read_doc mode=full 请求该怎么处理：
 *   - 请求区间已读过 → duplicate（桩提示，不再占 token）；
 *   - 新文档超出篇数配额 / 新字符超出总配额 → 拒绝并说明原因；
 *   - 否则返回可读区间与更新后的账本（新字符计入配额）。
 */
export function planFullRead(input: {
  budget: FullReadBudget;
  docId: string;
  title: string;
  contentLength: number;
  offset: number;
  maxChars: number;
  maxDocs?: number;
  maxCharsTotal?: number;
}): FullReadCheck {
  const maxDocs = input.maxDocs ?? MAX_FULL_READ_DOCS;
  const maxCharsTotal = input.maxCharsTotal ?? MAX_FULL_READ_CHARS;
  const start = Math.max(0, Math.floor(input.offset));
  const end = Math.min(input.contentLength, start + Math.max(1, Math.floor(input.maxChars)));
  if (start >= input.contentLength) {
    return {
      ok: false,
      reason: "duplicate",
      text: `offset=${start} 已超出《${input.title}》正文长度（${input.contentLength} 字符），没有可续读内容。`,
    };
  }
  const existing = input.budget.docs[input.docId];
  if (existing && rangeCovered(existing.ranges, start, end)) {
    return {
      ok: false,
      reason: "duplicate",
      text:
        `本任务已读过《${input.title}》(docId=${input.docId}) 的这段区间（offset=${start}），` +
        "内容见上文，不重复返回。如需其他部分请传新的 offset。",
    };
  }
  const docCount = Object.keys(input.budget.docs).length;
  if (!existing && docCount >= maxDocs) {
    return {
      ok: false,
      reason: "doc_quota",
      text:
        `本任务全文读取配额已用尽（最多 ${maxDocs} 篇）。` +
        "请基于已读内容继续，或改用 read_doc mode=summary / outline 查看结构。",
    };
  }
  const ranges = existing?.ranges ?? [];
  const covered = coveredChars(ranges, start, end);
  const newChars = Math.max(0, end - start - covered);
  if (input.budget.totalChars + newChars > maxCharsTotal) {
    return {
      ok: false,
      reason: "char_quota",
      text:
        `本任务全文读取字符配额已用尽（最多 ${maxCharsTotal} 字符，已用 ${input.budget.totalChars}）。` +
        "请基于已读内容继续，或改用 mode=summary / outline。",
    };
  }
  const next: FullReadBudget = {
    docs: {
      ...input.budget.docs,
      [input.docId]: {
        title: input.title,
        ranges: mergeRanges([...ranges, { start, end }]),
      },
    },
    totalChars: input.budget.totalChars + newChars,
  };
  return { ok: true, offset: start, end, chars: end - start, next };
}

/* ------------------------------ 步间裁剪 ------------------------------ */

export interface PruneCandidate {
  message: ChatMessage;
  docId: string;
  title: string;
  /** 已被裁剪过（上下文中已是桩）：不再重复计数。 */
  pruned?: boolean;
}

export interface PruneInput {
  messages: ChatMessage[];
  toolDefs?: readonly ToolDefinition[];
  maxContextTokens: number;
  candidates: readonly PruneCandidate[];
  keepRecent?: number;
}

export interface PruneResult {
  messages: ChatMessage[];
  omitted: number;
  savedTokens: number;
  before: number;
  after: number;
  /** 被替换成桩的 toolCallId（调用方据此标记候选，避免重复处理）。 */
  prunedToolCallIds: string[];
  skipped?: "under_threshold" | "base_exceeds_limit" | "no_candidates";
}

export function fullReadStub(title: string, docId: string): string {
  return `[已读《${title}》(docId=${docId})，全文已省略（预算裁剪）]`;
}

/** 估算消息 + 工具 schema 的输入 token（轻量字符估算，用于裁剪触发）。 */
export function estimateContextTokens(
  messages: readonly ChatMessage[],
  toolDefs?: readonly ToolDefinition[],
): number {
  let total = 0;
  for (const m of messages) total += estimateTokens(m.content ?? "") + 4;
  if (toolDefs && toolDefs.length > 0) total += estimateTokens(JSON.stringify(toolDefs));
  return total;
}

/**
 * 步间确定性裁剪：超过 maxContextTokens 的 60% 时，把**较早**的 read_doc 全文
 * 工具结果替换为桩摘要（保留最近 keepRecent 条、system、首条任务消息、工具 schema）。
 * 基础前缀本身超过 maxContextTokens 时跳过（不裁骨架）。纯函数，不改入参数组。
 */
export function pruneFullReadResults(input: PruneInput): PruneResult {
  const keepRecent = input.keepRecent ?? KEEP_RECENT_FULL_READS;
  const { messages, toolDefs } = input;
  const before = estimateContextTokens(messages, toolDefs);

  const eligible = input.candidates
    .filter((c) => !c.pruned)
    .slice(0, Math.max(0, input.candidates.filter((c) => !c.pruned).length - keepRecent));
  const hasEligible = eligible.some((c) => messages.includes(c.message));

  if (before > input.maxContextTokens) {
    // 安全兜底：基础前缀单独就算超水位，说明骨架 / 素材本身很大——不裁剪前缀。
    const baseTokens =
      estimateTokens(messages[0]?.content ?? "") +
      estimateTokens(messages[1]?.content ?? "") +
      estimateTokens(JSON.stringify(toolDefs ?? []));
    if (baseTokens > input.maxContextTokens) {
      return {
        messages,
        omitted: 0,
        savedTokens: 0,
        before,
        after: before,
        prunedToolCallIds: [],
        skipped: "base_exceeds_limit",
      };
    }
  }
  if (before <= input.maxContextTokens * CONTEXT_PRUNE_TRIGGER_RATIO) {
    return {
      messages,
      omitted: 0,
      savedTokens: 0,
      before,
      after: before,
      prunedToolCallIds: [],
      skipped: "under_threshold",
    };
  }
  if (!hasEligible) {
    return {
      messages,
      omitted: 0,
      savedTokens: 0,
      before,
      after: before,
      prunedToolCallIds: [],
      skipped: "no_candidates",
    };
  }

  let after = before;
  let omitted = 0;
  const prunedIds = new Set<string>();
  const candidateByMessage = new Map<ChatMessage, PruneCandidate>();
  for (const c of eligible) candidateByMessage.set(c.message, c);

  const nextMessages = messages.map((msg) => {
    if (after <= input.maxContextTokens * CONTEXT_PRUNE_TRIGGER_RATIO) return msg;
    const candidate = candidateByMessage.get(msg);
    if (!candidate) return msg;
    const stub = fullReadStub(candidate.title, candidate.docId);
    after -= estimateTokens(msg.content) - estimateTokens(stub);
    omitted += 1;
    if (msg.toolCallId) prunedIds.add(msg.toolCallId);
    return { ...msg, content: stub };
  });

  return {
    messages: nextMessages,
    omitted,
    savedTokens: Math.max(0, before - after),
    before,
    after: Math.max(0, after),
    prunedToolCallIds: [...prunedIds],
  };
}
