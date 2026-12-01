import { prisma } from "@/lib/db";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";
import { docWriteData, parseStringArray } from "@/lib/db-mappers";
import { appendSection } from "@/lib/documents/compose";
import { createDoc } from "@/lib/documents/types";
import { logEvent } from "@/lib/observability";
import { uniqueTokens } from "@/lib/search/tokenize";
import type { ToolExecContext } from "@/lib/extensions/types";

/**
 * wiki_upsert 的核心逻辑（智库实施方案 任务 1.1/1.3）：AI 整理归档的服务端落点。
 *
 * 防幻觉沉淀的机制设计：整理产物**先进 Inbox 草稿**，人审后转正（拍板⑤）。
 * 真实落点：
 *   - 未命中同名页 → 新建 `inbox=true, docKind="synthesis"` 草稿，人审后转正；
 *     Inbox 草稿跳过语义生成的现状不变，转正时才排程。
 *   - 命中同名 synthesis 页 → 段落级去重后追加。那页已经被人确认过（或同为
 *     草稿），追加保持它原有的 inbox 状态；重复内容只跳过、不重复灌（任务 1.3）。
 *
 * 纯函数（splitParagraphs / jaccard / filterDuplicateParagraphs）独立导出，
 * verify 直测不拉数据库。
 *
 * 阶段三 E（智库可感知方案）补充：返回从纯 text 升级为 `{ text, meta }`——
 * text 给模型转述；meta（outcome/docId/kept/dropped）经 ToolResult 附言通道
 * 交给 /api/chat 写状态帧，整理完成卡的"✓ 已放入收件箱 + 去确认"由
 * **真实落库结果**驱动，不从转述文字里猜。
 */

export interface WikiUpsertInput {
  /** 目标主题页标题：同名 synthesis 页存在则并入，否则新建。 */
  page: string;
  /** 整理后的 markdown（可含块围栏；坏的围栏渲染层会诚实降级，不阻断入库）。 */
  content: string;
  /** 本次整理做了什么（事件留痕 + 给模型的回复素材）。 */
  summary: string;
  /** 整理引用了哪些文档（docId，溯源计量用）。 */
  sourceDocIds: string[];
}

/** 整理结果的结构化附言（给状态帧 / 整理完成卡，阶段三 E）。 */
export type WikiUpsertMeta = {
  outcome: "created" | "merged" | "noop";
  title: string;
  /** 落库文档 id（noop 时是已有页 id，其余是新写/并入的页 id）。 */
  docId?: string;
  kept?: number;
  dropped?: number;
  /** 模型声明引用的源文档数。 */
  sources: number;
}

/* --------------------------- 段落级词法去重（任务 1.3） --------------------------- */

/** markdown 空行分节；首尾空白段落丢弃。 */
export function splitParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function tokenSet(text: string): Set<string> {
  return new Set(uniqueTokens(text));
}

/**
 * 相似度：Jaccard 对"复述时多说几个字"太苛刻（bigram 并集随措辞膨胀，
 * 复述句往往落不进阈值），这里用 **overlap 系数**（交集 / 较小集合）——
 * 短的那段基本被长的那段覆盖即判重，对长度差稳健。空集合记 0。
 */
export function tokenOverlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let inter = 0;
  for (const t of small) if (large.has(t)) inter += 1;
  return inter / small.size;
}

/** 相似度阈值：0.7 以上视为"同一段内容换了个说法"。实测定，先给保守值。 */
export const WIKI_DUP_THRESHOLD = 0.7;

/**
 * 把 incoming 相对 existing 做段落级去重：与已有段落（或本批已保留段落）
 * 相似度 ≥ 阈值的直接丢——重复整理不重复追加，是 SAVE"并入而非另存"的底线。
 * 纯函数：测试覆盖 全新/全重复/混合/批内自重复/阈值行为。
 */
export function filterDuplicateParagraphs(
  existing: string,
  incoming: string,
  threshold: number = WIKI_DUP_THRESHOLD,
): { content: string; dropped: number; kept: number } {
  const existingSets = splitParagraphs(existing).map(tokenSet);
  const kept: string[] = [];
  let dropped = 0;
  for (const para of splitParagraphs(incoming)) {
    const set = tokenSet(para);
    const dup = existingSets.some((es) => tokenOverlap(es, set) >= threshold);
    if (dup) {
      dropped += 1;
      continue;
    }
    // 本批内也要去重：incoming 里两段互为复述时只留第一段。
    existingSets.push(set);
    kept.push(para);
  }
  return { content: kept.join("\n\n"), dropped, kept: kept.length };
}

/* ------------------------------- 落库（IO 层） ------------------------------- */

function parseMessageIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.every((id) => typeof id === "string") ? parsed : [];
  } catch {
    return [];
  }
}

/** id 并集去重（sourceDocIds 多轮整理只增不减）。 */
export function unionIds(existing: string[], incoming: string[]): string[] {
  return [...new Set([...existing, ...incoming])];
}

/**
 * 整理归档的唯一入口（wiki_upsert 工具的 execute 调这里）。
 *
 * 返回给模型的文字必须交代清楚：并入了哪页、去重了几段、草稿等人转正——
 * 模型据此用一两句话转告用户，不要复述整理全文。
 * 任何失败由 runTool 的 catch 兜底（错误回传模型，不带崩回复流）。
 */
export async function wikiUpsert(
  input: WikiUpsertInput,
  ctx: ToolExecContext,
): Promise<{ text: string; meta: WikiUpsertMeta }> {
  const page = input.page.trim() || "未命名主题页";
  const sources = input.sourceDocIds.length;

  const existing = await prisma.document.findFirst({
    where: { ownerId: ctx.ownerId, docKind: "synthesis", title: page },
    orderBy: { updatedAt: "desc" },
    select: { id: true, content: true, inbox: true, sourceMessageIds: true, sourceDocIds: true },
  });

  if (existing) {
    const filtered = filterDuplicateParagraphs(existing.content, input.content);
    if (filtered.kept === 0) {
      logEvent("wiki.ingest", {
        outcome: "noop",
        docId: existing.id.slice(0, 8),
        dropped: filtered.dropped,
        sources,
      });
      return {
        text:
          `主题页《${page}》已经有这段内容了（${filtered.dropped} 段重复已跳过，没有写入）。` +
          `不要再调用一次重复整理；把本次真正的新结论讲给用户即可。`,
        meta: {
          outcome: "noop",
          title: page,
          docId: existing.id,
          dropped: filtered.dropped,
          sources,
        },
      };
    }

    const doc = createDoc({
      id: existing.id,
      title: page,
      content: appendSection(existing.content, filtered.content),
      inbox: existing.inbox,
      sourceMessageIds: parseMessageIds(existing.sourceMessageIds),
      // 引用取并集：同一主题页多轮整理，源文档集合只增不减——
      // 这列是 P2 体检查"引用的源文档已删除"的数据源。
      sourceDocIds: unionIds(parseStringArray(existing.sourceDocIds ?? "[]"), input.sourceDocIds),
    });
    const write = docWriteData(doc);
    const { id: _omit, ...updateData } = write;
    await prisma.document.update({ where: { id: existing.id }, data: updateData });
    await syncDocumentLinks(existing.id, ctx.ownerId, doc.content); // 双链派生表重算（P3）

    logEvent("wiki.ingest", {
      outcome: "merged",
      docId: existing.id.slice(0, 8),
      kept: filtered.kept,
      dropped: filtered.dropped,
      sources,
      inbox: existing.inbox,
    });
    return {
      text:
        `已把整理内容并入主题页《${page}》${existing.inbox ? "（目前是收件箱草稿）" : ""}：` +
        `新增 ${filtered.kept} 段、跳过 ${filtered.dropped} 段重复。` +
        `用一两句话告诉用户整理了什么即可，不要在正文里复述整理后的全文。`,
      meta: {
        outcome: "merged",
        title: page,
        docId: existing.id,
        kept: filtered.kept,
        dropped: filtered.dropped,
        sources,
      },
    };
  }

  const doc = createDoc({
    title: page,
    content: input.content.trim(),
    inbox: true,
    sourceConversationId: ctx.conversationId || undefined,
    sourceDocIds: input.sourceDocIds,
  });
  const created = await prisma.document.create({
    data: { ...docWriteData(doc), ownerId: ctx.ownerId, docKind: "synthesis" },
    select: { id: true },
  });
  await syncDocumentLinks(created.id, ctx.ownerId, doc.content); // 双链派生表重算（P3）

  logEvent("wiki.ingest", {
    outcome: "created",
    docId: created.id.slice(0, 8),
    sources,
  });
  return {
    text:
      `已新建主题页《${page}》并写入整理内容（收件箱草稿，用户在文档区确认后才转正）。` +
      `用一两句话告诉用户整理了什么、存进了哪篇主题页草稿，不要复述全文。`,
    meta: { outcome: "created", title: page, docId: created.id, sources },
  };
}
