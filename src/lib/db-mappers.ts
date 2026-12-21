import { parseBlocks } from "@/lib/chat/blocks-parser";
import { normalizeDocRefs } from "@/lib/chat/doc-refs";
import type { ChatMessage } from "@/lib/chat/types";
import type { Doc, DocSemantics, DocSummary } from "@/lib/documents/types";
import { markdownToPlainText } from "@/lib/format";
import { buildSearchText } from "@/lib/search/tokenize";
import { stripInlineImages } from "@/lib/documents/images";

/**
 * 数据库行 ↔ 应用对象的翻译层。
 *
 * 集中放在一个文件里，是为了让"存储细节"只泄漏到这一处：
 *   - 应用层用的是毫秒时间戳、`undefined` 表示缺省；
 *   - 数据库用的是 DateTime、JSON 字符串、NULL。
 * 两边各自保持自己最自然的形态，转换规则写在一处，就不容易在某个路由里漏掉一次 parse。
 *
 * 这里刻意用结构化接口（而不是导入 @prisma/client 的生成类型）描述"行"，
 * 好处是 mapper 可以被单测直接喂普通对象，也不必等 prisma generate。
 */

/* ----------------------------- 消息 ----------------------------- */

export interface MessageRow {
  id: string;
  role: string;
  content: string;
  /** 图片附件：JSON 字符串数组 [{ mimeType, dataUrl }]，无图时为 null。 */
  attachments: string | null;
  /** 附加状态：{ task?: ChatTaskRef; docRefs?: ChatDocRef[] }，旧行为 null。 */
  meta?: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  done: boolean;
  aborted: boolean;
  createdAt: Date;
}

/** 解析 attachments 列；任何损坏都退化为 undefined（无图），不抛错。 */
export function parseAttachments(raw: string | null): ChatMessage["images"] {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
    const images = parsed.filter(
      (item): item is NonNullable<ChatMessage["images"]>[number] =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as Record<string, unknown>).mimeType === "string" &&
        typeof (item as Record<string, unknown>).dataUrl === "string",
    );
    return images.length > 0 ? images : undefined;
  } catch {
    return undefined;
  }
}

/** 解析 meta 列里的任务引用；损坏 / 旧数据一律退化为 undefined，不抛错。 */
export function parseTaskMeta(raw: string | null | undefined): ChatMessage["task"] {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return undefined;
    const task = (parsed as Record<string, unknown>).task;
    if (!task || typeof task !== "object") return undefined;
    const row = task as Record<string, unknown>;
    if (typeof row.id !== "string" || row.id.length === 0) return undefined;
    return {
      id: row.id,
      kind: typeof row.kind === "string" ? row.kind : "",
      label: typeof row.label === "string" ? row.label : undefined,
      goal: typeof row.goal === "string" ? row.goal : "",
    };
  } catch {
    return undefined;
  }
}

/** 解析 meta 列里的文档引用；损坏 / 旧数据退化为 undefined，不抛错。 */
export function parseDocRefsMeta(
  raw: string | null | undefined,
): ChatMessage["docRefs"] {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return undefined;
    const docRefs = normalizeDocRefs(
      (parsed as Record<string, unknown>).docRefs,
    );
    return docRefs.length > 0 ? docRefs : undefined;
  } catch {
    return undefined;
  }
}

export function toChatMessage(row: MessageRow): ChatMessage {
  const hasUsage = row.inputTokens !== null || row.outputTokens !== null;
  const docRefs = parseDocRefsMeta(row.meta ?? null);
  return {
    id: row.id,
    role: row.role === "assistant" ? "assistant" : "user",
    content: row.content,
    images: parseAttachments(row.attachments ?? null),
    docRefs,
    createdAt: row.createdAt.getTime(),
    usage: hasUsage
      ? { inputTokens: row.inputTokens ?? 0, outputTokens: row.outputTokens ?? 0 }
      : undefined,
    done: row.done,
    aborted: row.aborted || undefined,
    task: parseTaskMeta(row.meta ?? null),
  };
}

export function messageWriteData(conversationId: string, message: ChatMessage) {
  const meta: Record<string, unknown> = {};
  if (message.task) meta.task = message.task;
  const docRefs = normalizeDocRefs(message.docRefs);
  if (docRefs.length > 0) meta.docRefs = docRefs;
  return {
    id: message.id,
    conversationId,
    role: message.role,
    content: message.content,
    attachments:
      message.images && message.images.length > 0
        ? JSON.stringify(message.images)
        : null,
    // 任务卡 / 文档引用都是附加状态，与正文分开存：正文照旧是唯一事实来源。
    meta: Object.keys(meta).length > 0 ? JSON.stringify(meta) : null,
    inputTokens: message.usage?.inputTokens ?? null,
    outputTokens: message.usage?.outputTokens ?? null,
    done: message.done ?? true,
    aborted: message.aborted ?? false,
  };
}

/**
 * 从消息正文派生 Block 索引行。
 *
 * 注意方向性：**渲染永远读 content，不读这张表**。
 * content 是事实来源，Block 只是"为了让数据库能直接回答关于块的查询"而建的索引；
 * 因此解析规则升级后，历史消息重放会自动得到新结果，索引行重建一次即可对齐。
 */
export function deriveBlockRows(
  content: string,
): Array<{ kind: string; payload: string; ordinal: number }> {
  return parseBlocks(content).map((block, ordinal) => ({
    kind: block.kind,
    payload: JSON.stringify(block),
    ordinal,
  }));
}

/* ----------------------------- 文档 ----------------------------- */

export interface DocumentRow {
  id: string;
  title: string;
  content: string;
  blocks: string;
  inbox: boolean;
  pinned: boolean;
  tags: string;
  folderId: string | null;
  sourceConversationId: string | null;
  sourceMessageIds: string;
  /** 整理引用的源文档（JSON 数组；wiki_upsert 写，P2 体检读）。 */
  sourceDocIds?: string;
  /** 外部来源 provenance（剪藏/RSS；部分 select 子集查询不带，故可空）。 */
  sourceType?: string | null;
  sourceUrl?: string | null;
  externalId?: string | null;
  fetchedAt?: Date | null;
  shareId: string | null;
  publishedAt: Date | null;
  /** 语义派生字段（docs/03-文档系统与协作/上下文系统设计.md §3.2）。 */
  summary: string;
  aiTags: string;
  docKind: string;
  semanticsHash: string;
  summaryManual: boolean;
  aiTagsManual: boolean;
  docKindManual: boolean;
  /** 语义生成状态（queued / running / ok / failed / ""，见 DocSemantics.status）。 */
  semanticsStatus: string;
  createdAt: Date;
  updatedAt: Date;
}

/** 解析 JSON 字符串数组（tags / sourceMessageIds）；任何损坏都退化为空数组。 */
export function parseStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export function toDoc(row: DocumentRow): Doc {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    inbox: row.inbox,
    pinned: row.pinned,
    tags: parseStringArray(row.tags),
    folderId: row.folderId ?? undefined,
    sourceConversationId: row.sourceConversationId ?? undefined,
    sourceMessageIds: parseStringArray(row.sourceMessageIds),
    sourceDocIds: parseStringArray(row.sourceDocIds ?? "[]"),
    sourceType: row.sourceType ?? undefined,
    sourceUrl: row.sourceUrl ?? undefined,
    externalId: row.externalId ?? undefined,
    fetchedAt: row.fetchedAt ? row.fetchedAt.getTime() : undefined,
    semantics: {
      summary: row.summary,
      aiTags: parseStringArray(row.aiTags),
      docKind: row.docKind,
      summaryManual: row.summaryManual,
      aiTagsManual: row.aiTagsManual,
      docKindManual: row.docKindManual,
      hash: row.semanticsHash,
      status: (row.semanticsStatus ?? "") as DocSemantics["status"],
    },
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    publishedAt: row.publishedAt ? row.publishedAt.getTime() : undefined,
    shareId: row.shareId ?? undefined,
  };
}

/** 列表形态：不带正文（正文可能有几十 KB），只给摘要与块数。 */
export function toDocSummary(row: DocumentRow): DocSummary {
  let blockCount = 0;
  try {
    const parsed: unknown = JSON.parse(row.blocks);
    if (Array.isArray(parsed)) blockCount = parsed.length;
  } catch {
    // 索引坏了不影响列表：块数退化成 0，摘要仍从 content 算。
  }

  return {
    id: row.id,
    title: row.title,
    inbox: row.inbox,
    pinned: row.pinned,
    tags: parseStringArray(row.tags),
    folderId: row.folderId ?? undefined,
    docKind: row.docKind,
    sourceConversationId: row.sourceConversationId ?? undefined,
    sourceType: row.sourceType ?? undefined,
    sourceUrl: row.sourceUrl ?? undefined,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    excerpt: markdownToPlainText(row.content, 140),
    blockCount,
  };
}

export function docWriteData(doc: Doc) {
  return {
    id: doc.id,
    title: doc.title,
    content: doc.content,
    blocks: deriveDocumentBlocks(doc.content),
    // 检索列跟着正文一起写：它是派生数据，单独漏更新就会出现"改了却搜不到"。
    // AI 摘要也进检索列（语义字段落库时会带摘要重算，见 lib/context/semantics.ts）。
    searchText: buildSearchText({
      title: doc.title,
      content: doc.content,
      summary: doc.semantics?.summary,
      tags: doc.tags,
    }),
    inbox: doc.inbox,
    pinned: doc.pinned,
    tags: JSON.stringify(doc.tags),
    folderId: doc.folderId ?? null,
    sourceConversationId: doc.sourceConversationId ?? null,
    sourceMessageIds: JSON.stringify(doc.sourceMessageIds),
    sourceDocIds: JSON.stringify(doc.sourceDocIds ?? []),
    sourceType: doc.sourceType ?? null,
    sourceUrl: doc.sourceUrl ?? null,
    externalId: doc.externalId ?? null,
    fetchedAt: doc.fetchedAt ? new Date(doc.fetchedAt) : null,
  };
}

/**
 * content 的派生索引（与 deriveBlockRows 同构：坏的围栏就是不会成为块）。
 *
 * blocks 只是缓存（渲染一律从 content 现解析），所以图在这里换成一句占位文字：
 * 避免每份文档把几 MB base64 再复制一份进 blocks 列；块数/顺序都不变。
 * 事实源 content 里仍是完整的图片，分享快照、版本回滚都不受影响。
 */
export function deriveDocumentBlocks(content: string): string {
  return JSON.stringify(parseBlocks(stripInlineImages(content)));
}

/* ----------------------------- 杂项 ----------------------------- */

/** 用首条用户输入生成会话标题：截断到一眼能读完的长度，去掉换行。 */
export function titleFromPrompt(text: string, max = 24): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "新对话";
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** 生成分享 id：短、可读、无歧义字符（避免用户手抄时混淆 0/O、1/l）。 */
export function newShareId(): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < 10; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}
