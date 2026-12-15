import { z } from "zod";

import { prisma } from "@/lib/db";
import { notifyActivity } from "@/lib/documents/activity";
import { appendSection } from "@/lib/documents/compose";
import { AGENT_WRITABLE_DOC_KINDS } from "@/lib/documents/taxonomy";
import { DOC_TAGS_MAX, normalizeTag } from "@/lib/documents/tags";
import { logEvent } from "@/lib/observability";
import { WIKI_STRUCTURE_PROPOSAL_LIMITS } from "@/lib/wiki/limits";

import type { ProposalKind } from "./types";

/**
 * 提案负载（AgentProposal.payload）的 schema 与写入路径（docs/05-对话与Agent/Agent编排方案.md §4.2/§7，A1）。
 *
 * 五种 kind 的 payload 形状各不相同，但共用两条规矩：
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
  /** 白名单（主流程审查 M3）：除 index 外的 docKind；brief / synthesis 是主线产出。 */
  docKind: z.enum(AGENT_WRITABLE_DOC_KINDS).optional(),
  /** 引用的源文档（写进 Document.sourceDocIds，P2 体检用）。 */
  sourceDocIds: z.array(z.string().max(64)).max(20).default([]),
});
export type NewDocPayload = z.infer<typeof newDocPayloadSchema>;

/**
 * merge：把多篇重复 / 相似的草稿合并成一篇新文档（B3）。
 *
 * 与 new_doc 的区别只有 `sourceDocIds` 必填且 ≥2——它表达"这一篇是归并来的"。
 * 接受时与 new_doc 走同一写路径（createDoc + sourceDocIds），源文档不删不改：
 * 归并是"新建一个更好的版本"，删除来源仍由人决定（红线：Agent 不直接动定稿）。
 */
export const mergePayloadSchema = z.object({
  title: z.string().trim().min(1).max(60),
  content: z.string().min(1).max(MAX_NEW_DOC_CONTENT),
  tags: z.array(tagSchema).max(10).default([]),
  /** 同 new_doc 的白名单（主流程审查 M3）。 */
  docKind: z.enum(AGENT_WRITABLE_DOC_KINDS).optional(),
  sourceDocIds: z.array(z.string().max(64)).min(2).max(20),
});
export type MergePayload = z.infer<typeof mergePayloadSchema>;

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

/** edit_doc 正文上限（方案 §5.4 硬规矩 2：与 new_doc 40k 同口径）。 */
export const MAX_EDIT_CONTENT = 40_000;

/** edit_doc：整篇改写（A2）。title 可选——只改正文就不传。 */
export const editPayloadSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  newContent: z.string().min(1).max(MAX_EDIT_CONTENT),
  /**
   * 并入主题页时本次新增引用的源文档（主题页编译一致性 P0-1）。
   * 可选：普通改写不带；签收时与现有来源求并集（只增不减），不替代正文引用解析兜底。
   */
  sourceDocIds: z.array(z.string().max(64)).max(20).optional(),
});
export type EditPayload = z.infer<typeof editPayloadSchema>;

/**
 * link_suggestions：在文末「## 相关主题」段补 [[双链]]（A2）。
 * 只做加法——接受时不删除既有内容（删除属于 edit_doc 的职责）。
 */
export const linkSuggestionsPayloadSchema = z.object({
  links: z
    .array(
      z.object({
        targetTitle: z.string().trim().min(1).max(60),
        reason: z.string().trim().max(120).default(""),
      }),
    )
    .min(1)
    .max(8),
});
export type LinkSuggestionsPayload = z.infer<typeof linkSuggestionsPayloadSchema>;

/**
 * wiki_structure：一次可整批签收的索引结构调整（P3）。
 *
 * 没有 targetDocId——它改的是导航关系（`WikiIndexNode`）而不是某一篇文档的正文。
 * moves 复用与手动拖拽同一套校验（类型 / 草稿 / 环 / locked），creates 只是建索引节点；
 * 上限与「未归入至少 3 篇才建议新建」的口径统一放 `wiki/limits.ts`。
 */
export const wikiStructureMoveSchema = z.object({
  documentId: z.string().min(1).max(64),
  parentId: z.string().min(1).max(64).nullable(),
  position: z.number().int().min(0).max(9999).optional(),
});

export const wikiStructureCreateSchema = z.object({
  title: z.string().trim().min(1).max(60),
  parentId: z.string().min(1).max(64).nullable(),
});

export const wikiStructurePayloadSchema = z
  .object({
    summary: z.string().trim().min(1).max(300),
    moves: z
      .array(wikiStructureMoveSchema)
      .max(WIKI_STRUCTURE_PROPOSAL_LIMITS.maxMoves)
      .default([]),
    creates: z
      .array(wikiStructureCreateSchema)
      .max(WIKI_STRUCTURE_PROPOSAL_LIMITS.maxCreates)
      .default([]),
  })
  .refine((value) => value.moves.length + value.creates.length > 0, {
    message: "结构调整提案至少要有一条移动或新建",
    path: ["moves"],
  });
export type WikiStructurePayload = z.infer<typeof wikiStructurePayloadSchema>;

export type ProposalPayload =
  | NewDocPayload
  | MergePayload
  | TagsPayload
  | MovePayload
  | EditPayload
  | LinkSuggestionsPayload
  | WikiStructurePayload;

/**
 * 按 kind 解析 payload；任何损坏一律 null（调用方决定报错还是标 stale）。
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
    case "merge": {
      const parsed = mergePayloadSchema.safeParse(json);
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
    case "edit_doc": {
      const parsed = editPayloadSchema.safeParse(json);
      return parsed.success ? parsed.data : null;
    }
    case "link_suggestions": {
      const parsed = linkSuggestionsPayloadSchema.safeParse(json);
      return parsed.success ? parsed.data : null;
    }
    case "wiki_structure": {
      const parsed = wikiStructurePayloadSchema.safeParse(json);
      return parsed.success ? parsed.data : null;
    }
    default:
      return null;
  }
}

/**
 * 标签归一（唯一实现在 `documents/tags.ts`：trim + 去前导 `#` + 小写）。
 * 保留同名导出，既有调用点与回归不动。
 */
export { normalizeTag };

/** 文档标签总数上限（唯一来源 `DOC_TAGS_MAX`，防止提案把 tags 灌爆）。 */
export const MAX_DOC_TAGS = DOC_TAGS_MAX;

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

/** 相关主题段的固定标题（link_suggestions 的落点，方案 §7.2）。 */
export const RELATED_HEADING = "## 相关主题";

/**
 * 把链接子弹并入「## 相关主题」段（link_suggestions 接受路径的纯逻辑）：
 *   - 正文任何位置已出现 `[[标题]]` 的跳过（重复签收 / 人工已链过）；
 *   - 已有该段落 → 新子弹插到该段末尾（下一个标题之前），不另起一段；
 *   - 没有 → 追加完整段落。
 * 返回 null = 全部链接都已在正文里（调用方据此标 stale，不写空改动）。
 */
export function mergeRelatedSection(
  content: string,
  links: readonly { targetTitle: string; reason: string }[],
): string | null {
  const seen = new Set<string>();
  const fresh: { title: string; reason: string }[] = [];
  for (const link of links) {
    const title = link.targetTitle.replace(/\s+/g, " ").trim();
    if (!title || seen.has(title)) continue;
    seen.add(title);
    if (content.includes(`[[${title}]]`)) continue;
    fresh.push({ title, reason: link.reason.trim() });
  }
  if (fresh.length === 0) return null;

  const bullets = fresh
    .map((link) => (link.reason ? `- [[${link.title}]] — ${link.reason}` : `- [[${link.title}]]`))
    .join("\n");

  const lines = content.split("\n");
  const headIdx = lines.findIndex((line) => line.trim() === RELATED_HEADING);
  if (headIdx === -1) {
    return appendSection(content, `${RELATED_HEADING}\n\n${bullets}`);
  }
  // 段落末尾 = 下一个标题行之前（去掉尾部空行，插完补回一个空行）。
  let end = lines.length;
  for (let i = headIdx + 1; i < lines.length; i += 1) {
    if (/^#{1,6}\s/.test(lines[i].trim())) {
      end = i;
      break;
    }
  }
  let insertAt = end;
  while (insertAt > headIdx + 1 && lines[insertAt - 1].trim() === "") insertAt -= 1;
  const tail = end < lines.length ? ["", ...lines.slice(end)] : lines.slice(end);
  return [...lines.slice(0, insertAt), bullets, ...tail].join("\n");
}

/**
 * propose_links 的候选筛选（纯逻辑，verify 直测）：去重 / 去自身 / 去正文已链，
 * 并校验目标标题必须命中当前用户可见文档标题——没命中的丢弃并记入 missing
 * （不进 payload，避免批量/快签时造出幽灵双链）。
 */
export function filterLinkSuggestions(
  doc: { title: string; content: string },
  links: readonly { targetTitle: string; reason: string }[],
  visibleTitles: ReadonlySet<string>,
): { fresh: Array<{ targetTitle: string; reason: string }>; missing: string[] } {
  const seen = new Set<string>();
  const fresh: Array<{ targetTitle: string; reason: string }> = [];
  const missing: string[] = [];
  for (const link of links) {
    const title = link.targetTitle.replace(/\s+/g, " ").trim();
    if (!title || seen.has(title) || title === doc.title) continue;
    seen.add(title);
    if (doc.content.includes(`[[${title}]]`)) continue;
    if (!visibleTitles.has(title)) {
      missing.push(title);
      continue;
    }
    fresh.push({ targetTitle: title, reason: link.reason.trim() });
  }
  return { fresh, missing };
}

export interface CreateProposalInput {
  taskId: string;
  ownerId: string;
  kind: ProposalKind;
  /** new_doc 没有目标文档；其余 kind 必填。 */
  targetDocId?: string | null;
  /**
   * edit_doc 的并发依据：建提案那一刻目标文档的 updatedAt 毫秒数。
   * **由服务端从当前行读取**，模型不需要也不应该抄一串毫秒数——
   * 并发语义不变（接受时比对），少一个"模型抄错时间戳"的失败模式。
   */
  baseUpdatedAt?: number | null;
  payload: ProposalPayload;
  rationale: string;
}

/**
 * 落一条 pending 提案。
 *
 * 同一文档同一 kind 的旧 pending 提案先标 superseded（方案 §九-5：
 * "同一文档的 pending edit 提案只留最新"）——新提案基于更新的上下文，
 * 旧提案再签收大概率是错的，留着只会让人签两遍。
 *
 * 目标是**别人共享给我的文档**时，顺带写一条 type=agent 的活动流告知
 * 文档所有者（方案 §11 活动流合流："看到的是他的 Agent 在替我干活"）。
 */
export async function createAgentProposal(
  input: CreateProposalInput,
): Promise<{ id: string }> {
  // new_doc / merge 是"新建"提案，wiki_structure 改的是导航关系，
  // 三者都没有目标文档；其余 kind 必须指向一篇文档。
  if (
    input.kind !== "new_doc" &&
    input.kind !== "merge" &&
    input.kind !== "wiki_structure" &&
    !input.targetDocId
  ) {
    throw new Error(`${input.kind} 提案必须带 targetDocId`);
  }

  // 目标文档所有者：与下面的 supersede 合并成两次查询必须分开（updateMany 拿不到 ownerId）。
  const targetDoc = input.targetDocId
    ? await prisma.document.findUnique({
        where: { id: input.targetDocId },
        select: { ownerId: true },
      })
    : null;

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
      baseUpdatedAt:
        typeof input.baseUpdatedAt === "number" ? BigInt(input.baseUpdatedAt) : null,
      payload: JSON.stringify(input.payload),
      rationale: input.rationale.trim().slice(0, 300),
    },
    select: { id: true },
  });

  // 活动流合流：只对"别人的文档"通知所有者；自己的文档不吵自己。
  if (input.targetDocId && targetDoc && targetDoc.ownerId !== input.ownerId) {
    await notifyActivity({
      type: "agent",
      documentId: input.targetDocId,
      actorId: input.ownerId,
      targetId: targetDoc.ownerId,
      payload: { kind: input.kind },
    });
  }

  logEvent("agent.proposal.created", {
    kind: input.kind,
    targetKind: input.targetDocId ? "doc" : "none",
  });
  return row;
}

/**
 * 收敛某任务留下的全部 pending 提案（主流程审查 M9）：重跑任务前调用。
 *
 * `createAgentProposal` 的 supersede 只覆盖「同 targetDocId + 同 kind」，
 * `new_doc` / `merge` 没有目标文档——重跑后旧提案仍是 pending，用户会在
 * 任务台签两遍。状态沿用 `proposal-status.ts` 的唯一来源 `superseded`
 * （「已被取代」，不计入失效率分子）。返回被取代的条数。
 */
export async function supersedePendingOfTask(taskId: string): Promise<number> {
  const done = await prisma.agentProposal.updateMany({
    where: { taskId, status: "pending" },
    data: { status: "superseded", reviewedAt: new Date() },
  });
  return done.count;
}
