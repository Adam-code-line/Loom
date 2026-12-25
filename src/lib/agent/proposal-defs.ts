import { z } from "zod";

import { AGENT_WRITABLE_DOC_KINDS } from "@/lib/documents/taxonomy";
import { markdownToPlainText } from "@/lib/format";
import { WIKI_STRUCTURE_PROPOSAL_LIMITS } from "@/lib/wiki/limits";

import type { ProposalKind } from "./types";

/**
 * 提案类型注册表（评估 P1-2 / 批 2）：label / risk / requiresTargetDoc / schema /
 * summarize 只在这里定义一次。
 *
 * 新增一个提案 kind 的服务端改动收敛为两处：本表加一项 + `review.ts` 的分签收函数
 * （需要渲染新形态时再补 `views.ts` / 组件）。`parseProposalPayload`、
 * `createAgentProposal` 的目标文档校验、批量接受的低风险名单、摘要文案全部从表派生。
 *
 * 纯模块（schema + 文案映射，不碰 prisma / IO），客户端也能 import。
 */

export const MAX_NEW_DOC_CONTENT = 40_000;
export const MAX_EDIT_CONTENT = 40_000;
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

/** kind → payload 类型的映射（供表驱动的泛型约束用）。 */
export interface ProposalPayloadMap {
  new_doc: NewDocPayload;
  edit_doc: EditPayload;
  merge: MergePayload;
  tag_suggestions: TagsPayload;
  link_suggestions: LinkSuggestionsPayload;
  move: MovePayload;
  wiki_structure: WikiStructurePayload;
}

export type ProposalPayload = ProposalPayloadMap[ProposalKind];

export interface ProposalSummaryContext {
  /** 目标文档标题（已解析；没有目标文档时为空串）。 */
  docTitle: string;
  partitionLabel?: string;
  kindLabel: string;
  rationale: string;
}

export interface ProposalSummaryResult {
  /** 覆盖默认标题；不返回则用 docTitle / kindLabel。 */
  title?: string;
  /** 覆盖默认 detail（默认 rationale）。 */
  detail?: string;
}

export interface ProposalKindDef<K extends ProposalKind> {
  kind: K;
  label: string;
  /** 风险分档：low 才允许批量接受 / L0 自动生效。 */
  risk: "low" | "review";
  /** 是否必须绑定目标文档（createAgentProposal 校验）。 */
  requiresTargetDoc: boolean;
  /** 是否带完整正文（右栏「待签收」可读全文 / 编辑后签收）。 */
  docBody: boolean;
  /** 是否改动了某篇文档的实质内容（产出「本次改动」可见；索引结构调整不算）。 */
  contentChange: boolean;
  /** payload 唯一校验 schema（解析与签收共用）。 */
  schema: z.ZodType<ProposalPayloadMap[K], unknown>;
  /** 一条提案 → 一句人话摘要（/today 待签收列表、任务卡共用）。 */
  summarize(
    payload: ProposalPayloadMap[K],
    ctx: ProposalSummaryContext,
  ): ProposalSummaryResult;
}

/** 提案类型定义表（穷尽 ProposalKind：新增 kind 不登记会编译报错）。 */
export const PROPOSAL_DEFS = {
  new_doc: {
    kind: "new_doc",
    label: "新建文档",
    risk: "review",
    requiresTargetDoc: false,
    docBody: true,
    contentChange: false,
    schema: newDocPayloadSchema,
    summarize(payload, ctx) {
      return {
        title: payload.title,
        detail: markdownToPlainText(payload.content, 80),
      };
    },
  },
  edit_doc: {
    kind: "edit_doc",
    label: "编辑建议",
    risk: "review",
    requiresTargetDoc: true,
    docBody: true,
    contentChange: true,
    schema: editPayloadSchema,
    summarize(payload, ctx) {
      return { title: payload.title || ctx.docTitle || undefined };
    },
  },
  merge: {
    kind: "merge",
    label: "合并文档",
    risk: "review",
    requiresTargetDoc: false,
    docBody: true,
    contentChange: false,
    schema: mergePayloadSchema,
    summarize() {
      return {};
    },
  },
  tag_suggestions: {
    kind: "tag_suggestions",
    label: "标签建议",
    risk: "low",
    requiresTargetDoc: true,
    docBody: false,
    contentChange: true,
    schema: tagsPayloadSchema,
    summarize(payload, ctx) {
      return {
        detail: `+${payload.add.length} / -${payload.remove.length} 个标签 · ${ctx.rationale}`,
      };
    },
  },
  link_suggestions: {
    kind: "link_suggestions",
    label: "相关主题",
    risk: "low",
    requiresTargetDoc: true,
    docBody: false,
    contentChange: true,
    schema: linkSuggestionsPayloadSchema,
    summarize(payload, ctx) {
      return { detail: `补 ${payload.links.length} 个双链 · ${ctx.rationale}` };
    },
  },
  move: {
    kind: "move",
    label: "移动文件夹",
    risk: "low",
    requiresTargetDoc: true,
    docBody: false,
    contentChange: true,
    schema: movePayloadSchema,
    summarize(payload, ctx) {
      return {
        detail: `${payload.folderId ? "移动到文件夹" : "移回顶层"} · ${ctx.rationale}`,
      };
    },
  },
  wiki_structure: {
    kind: "wiki_structure",
    label: "调整索引结构",
    risk: "review",
    requiresTargetDoc: false,
    docBody: false,
    contentChange: false,
    schema: wikiStructurePayloadSchema,
    summarize(payload, ctx) {
      return {
        detail: `移动 ${payload.moves.length} 个节点 · 新建 ${payload.creates.length} 个索引 · ${ctx.rationale}`,
      };
    },
  },
} as const satisfies { [K in ProposalKind]: ProposalKindDef<K> };

/** 提案 kind 的中文名（任务台 / 文档页提案条共用）。 */
export const PROPOSAL_KIND_LABELS: Record<ProposalKind, string> = Object.fromEntries(
  (Object.keys(PROPOSAL_DEFS) as ProposalKind[]).map((kind) => [kind, PROPOSAL_DEFS[kind].label]),
) as Record<ProposalKind, string>;

/** 低风险提案（支持批量接受与铃铛一键）：从定义表的 risk 派生唯一一份。 */
export const LOW_RISK_PROPOSAL_KINDS: readonly ProposalKind[] = (
  Object.keys(PROPOSAL_DEFS) as ProposalKind[]
).filter((kind) => PROPOSAL_DEFS[kind].risk === "low");

export function isLowRiskProposalKind(kind: string | null | undefined): boolean {
  return (LOW_RISK_PROPOSAL_KINDS as readonly string[]).includes(kind ?? "");
}

/** 带完整正文的提案（右栏「待签收」预览全文 / 编辑后签收）：从定义表的 docBody 派生。 */
export const DOC_PROPOSAL_KINDS: readonly ProposalKind[] = (
  Object.keys(PROPOSAL_DEFS) as ProposalKind[]
).filter((kind) => PROPOSAL_DEFS[kind].docBody);

/**
 * 改动某篇文档的提案（产出「本次改动」分组）：从定义表的 contentChange 派生。
 * 索引结构调整（wiki_structure）改的是导航关系，不算文档改动，刻意不在名单里。
 */
export const CONTENT_CHANGE_PROPOSAL_KINDS: readonly ProposalKind[] = (
  Object.keys(PROPOSAL_DEFS) as ProposalKind[]
).filter((kind) => PROPOSAL_DEFS[kind].contentChange);

export function isContentChangeProposalKind(kind: string | null | undefined): boolean {
  return (CONTENT_CHANGE_PROPOSAL_KINDS as readonly string[]).includes(kind ?? "");
}

export function proposalDefinition(kind: string): ProposalKindDef<ProposalKind> | undefined {
  return (PROPOSAL_DEFS as Record<string, ProposalKindDef<ProposalKind>>)[kind];
}

/**
 * 按 kind 解析 payload；任何损坏一律 null（调用方决定报错还是标 stale）。
 * schema 查表（PROPOSAL_DEFS），新增 kind 不需要改这里。
 */
export function parseProposalPayload(kind: string, raw: string): ProposalPayload | null {
  const def = proposalDefinition(kind);
  if (!def) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = (def.schema as z.ZodType<ProposalPayload>).safeParse(json);
  return parsed.success ? parsed.data : null;
}
