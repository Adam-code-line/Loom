import { z } from "zod";

import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

import type { ProposalKind } from "./types";

/**
 * 提案负载（AgentProposal.payload）的 schema 与写入路径（docs/Agent编排方案.md §4.2/§7，A1）。
 *
 * 三种 kind 的 payload 形状各不相同，但共用两条规矩：
 *   1. **schema 是唯一事实来源**——工具产出先校验、签收（review.ts）再校验一次；
 *      任何不合法负载都不许落库、不许应用；
 *   2. **提案只是意图**——这里只写 AgentProposal 行，不碰任何文档。
 *
 * 纯函数（schema / mergeTags）与 DB 写入同文件：语义上是一体的，拆开只会让
 * "payload 形状"散成两处。verify 只 import 纯函数部分，不触发数据库连接。
 */

/** new_doc 正文上限（与 propose_edit 的 40k 同口径，方案 §5.4 硬规矩 2）。 */
export const MAX_NEW_DOC_CONTENT = 40_000;

/** 单个标签的长度上限（与 TagEditor 的输入限制同口径）。 */
export const MAX_TAG_LENGTH = 24;

const tagSchema = z.string().trim().min(1).max(MAX_TAG_LENGTH);

/** new_doc：新建一篇正式文档（拍板 ②：接受即转正）。 */
export const newDocPayloadSchema = z.object({
  title: z.string().trim().min(1).max(60),
  content: z.string().min(1).max(MAX_NEW_DOC_CONTENT),
  tags: z.array(tagSchema).max(10).default([]),
  docKind: z.string().max(20).optional(),
  /** 引用的源文档（写进 Document.sourceDocIds，P2 体检用）。 */
  sourceDocIds: z.array(z.string().max(64)).max(20).default([]),
});
export type NewDocPayload = z.infer<typeof newDocPayloadSchema>;

/** tag_suggestions：给目标文档并入 / 移除人工标签。 */
export const tagsPayloadSchema = z.object({
  add: z.array(tagSchema).max(10).default([]),
  remove: z.array(tagSchema).max(10).default([]),
});
export type TagsPayload = z.infer<typeof tagsPayloadSchema>;

/** move：移动目标文档到某个目录；folderId=null 表示移回根。 */
export const movePayloadSchema = z.object({
  folderId: z.string().max(64).nullable(),
});
export type MovePayload = z.infer<typeof movePayloadSchema>;

export type ProposalPayload = NewDocPayload | TagsPayload | MovePayload;

/**
 * 按 kind 解析 payload；任何损坏一律 null（调用方决定报错还是标 stale）。
 * A1 未涉及的 kind（edit_doc / link_suggestions）也返回 null——
 * 它们的接受路径还没实现，宁可拒绝也不要错误地"应用"。
 */
export function parseProposalPayload(
  kind: string,
  raw: string,
): ProposalPayload | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  switch (kind) {
    case "new_doc": {
      const parsed = newDocPayloadSchema.safeParse(json);
      return parsed.success ? parsed.data : null;
    }
    case "tag_suggestions": {
      const parsed = tagsPayloadSchema.safeParse(json);
      return parsed.success ? parsed.data : null;
    }
    case "move": {
      const parsed = movePayloadSchema.safeParse(json);
      return parsed.success ? parsed.data : null;
    }
    default:
      return null;
  }
}

/** 标签归一：trim + 小写（项目统一口径，见 AGENTS §5.4c「写前统一小写 + 去重」）。 */
export function normalizeTag(raw: string): string {
  return raw.trim().toLowerCase();
}

/** 文档标签总数上限：与 UI 的标签编辑器保持一致，防止提案把 tags 灌爆。 */
export const MAX_DOC_TAGS = 24;

/**
 * 合并标签：现有 ∪ add，再应用 remove（**remove 优先**——同一标签同时出现在
 * add 与 remove 时按"要移掉"处理，移除是更明确的意图）。全部归一为小写并去重。
 */
export function mergeTags(
  existing: readonly string[],
  add: readonly string[],
  remove: readonly string[],
): string[] {
  const out = new Set(existing.map(normalizeTag).filter(Boolean));
  for (const tag of add) {
    const normalized = normalizeTag(tag);
    if (normalized) out.add(normalized);
  }
  for (const tag of remove) out.delete(normalizeTag(tag));
  return [...out].slice(0, MAX_DOC_TAGS);
}

/* ------------------------------ 写入 ------------------------------ */

export interface CreateProposalInput {
  taskId: string;
  ownerId: string;
  kind: ProposalKind;
  /** new_doc 没有目标文档；其余 kind 必填。 */
  targetDocId?: string | null;
  payload: ProposalPayload;
  rationale: string;
}

/**
 * 落一条 pending 提案。
 *
 * 同一文档同一 kind 的旧 pending 提案先标 superseded（方案 §九-5：
 * "同一文档的 pending edit 提案只留最新"）——新提案基于更新的上下文，
 * 旧提案再签收大概率是错的，留着只会让人签两遍。
 */
export async function createAgentProposal(
  input: CreateProposalInput,
): Promise<{ id: string }> {
  if (input.kind !== "new_doc" && !input.targetDocId) {
    throw new Error(`${input.kind} 提案必须带 targetDocId`);
  }

  if (input.targetDocId) {
    await prisma.agentProposal.updateMany({
      where: {
        ownerId: input.ownerId,
        targetDocId: input.targetDocId,
        kind: input.kind,
        status: "pending",
      },
      data: { status: "superseded", reviewedAt: new Date() },
    });
  }

  const row = await prisma.agentProposal.create({
    data: {
      taskId: input.taskId,
      ownerId: input.ownerId,
      kind: input.kind,
      targetDocId: input.targetDocId ?? null,
      payload: JSON.stringify(input.payload),
      rationale: input.rationale.trim().slice(0, 300),
    },
    select: { id: true },
  });

  logEvent("agent.proposal.created", {
    kind: input.kind,
    targetKind: input.targetDocId ? "doc" : "none",
  });
  return row;
}
