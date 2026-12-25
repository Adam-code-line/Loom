import { prisma } from "@/lib/db";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";
import { docWriteData, parseStringArray } from "@/lib/db-mappers";
import { syncDocumentSources } from "@/lib/documents/sources";
import { mergedDocWhere, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { appendSection } from "@/lib/documents/compose";
import { createDoc } from "@/lib/documents/types";
import { logEvent } from "@/lib/observability";
import { ensureIndexPage } from "./ensure-index";
import { conflictMarker, detectConflict, type ParagraphConflict } from "./conflict";
import { extractDocIdRefs, filterVisibleSourceIds, unionSourceDocIds } from "./sources";
import { splitParagraphs, tokenOverlap, tokenSet } from "./text-similarity";
import { normalizeTitle, titleSimilarity, TITLE_DUPLICATE_THRESHOLD } from "./title";
import { effectiveSources, isSourceDuplicate } from "./topic-duplication";
import { recordContentUpdate } from "./updates-record";
import type { ToolExecContext } from "@/lib/extensions/types";

/**
 * wiki_upsert 的核心逻辑（智库实施方案 任务 1.1/1.3 + Wiki 能力补强 P0）：
 * AI 整理归档的服务端落点。
 *
 * 防幻觉沉淀的机制设计：整理产物**先进 Inbox 草稿**，人审后转正（拍板⑤）。
 * 真实落点：
 *   - 未命中同名页 → 新建 `inbox=true, docKind="synthesis"` 草稿，人审后转正；
 *     Inbox 草稿跳过语义生成的现状不变，转正时才排程。
 *   - 命中同名 synthesis 页 → 段落级去重后追加。那页已经被人确认过（或同为
 *     草稿），追加保持它原有的 inbox 状态；重复内容只跳过、不重复灌（任务 1.3）。
 *
 * P0 补强：
 *   1. **近似标题归并**：精确同名之外，标题 Dice ≥ 0.75 时不静默新建——
 *      返回候选清单让用户先选（`outcome="needs_choice"`）；
 *   2. **并发保护**：读-改-写包在事务里，并按 owner+标题取 advisory lock，
 *      两个整理请求不会互相覆盖或建出两页；
 *   3. **矛盾标记**：新段落与已有段落词面高度重合但数值/极性/反义方向相反时，
 *      照常写入但在段末加「待确认」标记，不覆盖旧结论（P0-2）。
 *
 * 纯函数（splitParagraphs / tokenOverlap / filterDuplicateParagraphs）独立导出，
 * verify 直测不拉数据库。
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

/** 近似标题候选（needs_choice 时给模型转问用户）。 */
export interface WikiUpsertCandidate {
  docId: string;
  title: string;
  sourceCount: number;
  inbox: boolean;
}

/** 整理结果的结构化附言（给状态帧 / 整理完成卡，阶段三 E）。 */
export type WikiUpsertMeta = {
  outcome: "created" | "merged" | "noop" | "needs_choice";
  title: string;
  /** 落库文档 id（noop / needs_choice 时可能缺省）。 */
  docId?: string;
  kept?: number;
  dropped?: number;
  /** 校准后实际可用的来源文档数。 */
  sources: number;
  /** 本次命中的疑似矛盾段数（已写入「待确认」标记）。 */
  conflicts?: number;
  /** needs_choice：近似标题候选（最多 3 个）。 */
  candidates?: WikiUpsertCandidate[];
};

/* --------------------------- 段落级词法去重（任务 1.3） --------------------------- */

/** 相似度阈值：0.7 以上视为"同一段内容换了个说法"。实测定，先给保守值。 */
export const WIKI_DUP_THRESHOLD = 0.7;

export { splitParagraphs, tokenOverlap };

export interface DuplicateFilterResult {
  content: string;
  dropped: number;
  kept: number;
  /** 被判为"疑似矛盾"的段落（已保留并加标记，不覆盖旧结论）。 */
  conflicts: ParagraphConflict[];
}

/**
 * 把 incoming 相对 existing 做段落级去重：
 *   - 与已有段落（或本批已保留段落）相似度 ≥ 阈值、且**没有矛盾信号** → 丢弃；
 *   - 相似但命中矛盾信号（数值/极性/反义）→ 保留，段末加「待确认」标记，
 *     并记入 conflicts——这是"发现矛盾时标记"的落点，不静默覆盖；
 *   - 不相似 → 保留。
 * 纯函数：测试覆盖 全新/全重复/混合/批内自重复/阈值行为/矛盾标记。
 */
export function filterDuplicateParagraphs(
  existing: string,
  incoming: string,
  threshold: number = WIKI_DUP_THRESHOLD,
): DuplicateFilterResult {
  const existingParagraphs = splitParagraphs(existing);
  const existingSets = existingParagraphs.map(tokenSet);
  const kept: string[] = [];
  const conflicts: ParagraphConflict[] = [];
  let dropped = 0;

  for (const para of splitParagraphs(incoming)) {
    const set = tokenSet(para);
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < existingSets.length; i += 1) {
      const score = tokenOverlap(existingSets[i], set);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    // 相似 → 判重；但先看是否矛盾：矛盾必须留下证据，不能当重复丢掉。
    if (bestScore >= threshold && bestIdx >= 0) {
      const signal = detectConflict(existingParagraphs[bestIdx], para);
      if (signal) {
        kept.push(`${para}\n\n${conflictMarker(signal)}`);
        conflicts.push({ ...signal, existing: existingParagraphs[bestIdx], incoming: para });
        existingParagraphs.push(para);
        existingSets.push(set);
        continue;
      }
      dropped += 1;
      continue;
    }

    // 本批内也要去重：incoming 里两段互为复述时只留第一段。
    existingParagraphs.push(para);
    existingSets.push(set);
    kept.push(para);
  }
  return { content: kept.join("\n\n"), dropped, kept: kept.length, conflicts };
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

/** 近似标题候选：排除归一后完全相同的（相同按精确命中处理）。 */
interface SynthesisRow {
  id: string;
  title: string;
  inbox: boolean;
  sourceDocIds: string;
  /** 正文（算有效来源用：声明 ∪ [docId] 引用）。 */
  content: string;
}

function nearTitleCandidates(rows: SynthesisRow[], page: string): SynthesisRow[] {
  const target = normalizeTitle(page);
  const scored = rows
    .filter((row) => normalizeTitle(row.title) !== target)
    .map((row) => ({ row, score: titleSimilarity(row.title, page) }))
    .filter((item) => item.score >= TITLE_DUPLICATE_THRESHOLD)
    .sort((a, b) => b.score - a.score || a.row.title.localeCompare(b.row.title, "zh"))
    .slice(0, 3);
  return scored.map((item) => item.row);
}

/**
 * 来源重合候选（方案 §4.3 的「对话整理」入口）：同一批素材被整理成另一篇
 * 主题页草稿时，标题可能毫不相似；这里按有效来源判重，走既有 needs_choice 流程。
 */
function sourceOverlapCandidates(rows: SynthesisRow[], sources: readonly string[]): SynthesisRow[] {
  if (sources.length < 2) return [];
  return rows
    .filter((row) =>
      isSourceDuplicate(
        sources,
        effectiveSources({
          sourceDocIds: parseStringArray(row.sourceDocIds ?? "[]"),
          content: row.content,
        }),
      ),
    )
    .slice(0, 3);
}

/** 两路候选合并去重（标题近似 + 来源重合），保持先出现者优先。 */
function mergeCandidates(...lists: SynthesisRow[][]): SynthesisRow[] {
  const seen = new Set<string>();
  const out: SynthesisRow[] = [];
  for (const list of lists) {
    for (const row of list) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
    }
  }
  return out;
}

function toCandidate(row: SynthesisRow): WikiUpsertCandidate {
  return {
    docId: row.id,
    title: row.title,
    sourceCount: parseStringArray(row.sourceDocIds ?? "[]").length,
    inbox: row.inbox,
  };
}

/** 事务内的「查-并/建」；返回值交给事务外做双链重算与事件。 */
interface UpsertTxResult {
  meta: WikiUpsertMeta;
  /** 写入后的正文（供事务外 syncDocumentLinks）；needs_choice 时为空。 */
  content: string;
  text: string;
  docId?: string;
  reason: "created" | "merged" | "noop" | "near_title";
  /** 正式主题页被合并时的前后快照（更新流日志在事务外写；草稿不记）。 */
  topicUpdate?: {
    before: { title: string; content: string; sourceDocIds: string[] };
    after: { title: string; content: string; sourceDocIds: string[] };
  };
}

/**
 * 整理归档的唯一入口（wiki_upsert 工具的 execute 调这里）。
 *
 * 返回给模型的文字必须交代清楚：并入了哪页、去重了几段、有没有疑似矛盾、
 * 草稿等人转正——模型据此用一两句话转告用户，不要复述整理全文。
 * 任何失败由 runTool 的 catch 兜底（错误回传模型，不带崩回复流）。
 */
export async function wikiUpsert(
  input: WikiUpsertInput,
  ctx: ToolExecContext,
): Promise<{ text: string; meta: WikiUpsertMeta }> {
  const page = input.page.trim() || "未命名主题页";
  // 模型声明 + 正文 [doc_x] 引用合并后统一校准：真实存在、可见、且不是派生内容。
  // 不能直接把模型传入的 id 写库——那会把主题页 / 索引页 / 简报 / 幽灵 id 写成来源。
  const declaredSources = unionSourceDocIds(input.sourceDocIds, extractDocIdRefs(input.content));
  const sourceDocIds = await filterVisibleSourceIds(ctx.ownerId, declaredSources);
  const sources = sourceDocIds.length;
  const lockKey = `${ctx.ownerId}:${normalizeTitle(page)}`;

  const result: UpsertTxResult = await prisma.$transaction(async (tx) => {
    // 并发保护：同一 owner + 目标页的整理串行化（事务结束自动释放）。
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey})::bigint)`;

    const rows = await tx.document.findMany({
      // 被并页（重定向）不参与同名命中 / 候选：它的身份已归到目标页（合并方案 §4.5）。
      where: { ownerId: ctx.ownerId, docKind: TOPIC_DOC_KIND, ...mergedDocWhere() },
      orderBy: { updatedAt: "desc" },
      select: { id: true, title: true, inbox: true, sourceDocIds: true, content: true },
    });

    const target = normalizeTitle(page);
    const exact = rows.find((row) => normalizeTitle(row.title) === target);

    if (!exact) {
      const candidates = mergeCandidates(
        nearTitleCandidates(rows, page),
        sourceOverlapCandidates(rows, sourceDocIds),
      );
      if (candidates.length > 0) {
        const list = candidates
          .map(
            (row) =>
              `《${row.title}》（${parseStringArray(row.sourceDocIds ?? "[]").length} 篇来源${row.inbox ? "，收件箱草稿" : ""}）`,
          )
          .join("、");
        return {
          meta: {
            outcome: "needs_choice" as const,
            title: page,
            sources,
            candidates: candidates.map(toCandidate),
          },
          content: "",
          docId: undefined,
          reason: "near_title" as const,
          text:
            `已经有近似标题或来源重合的主题页：${list}。` +
            `**本次没有新建，也没有写入**。先问用户是并入其中一篇（用那篇的完整标题再调用一次），` +
            `还是确实要另建《${page}》。不要擅自选一个标题。`,
        } satisfies UpsertTxResult;
      }
    }

    if (exact) {
      const existing = await tx.document.findFirst({
        where: { id: exact.id },
        select: {
          content: true,
          inbox: true,
          sourceMessageIds: true,
          sourceDocIds: true,
          autoSourceDocIds: true,
          title: true,
        },
      });
      if (!existing) {
        return {
          meta: { outcome: "noop" as const, title: page, sources },
          content: "",
          docId: undefined,
          reason: "noop" as const,
          text: `主题页《${page}》刚刚被别人删除了，本次没有写入。`,
        } satisfies UpsertTxResult;
      }

      const filtered = filterDuplicateParagraphs(existing.content, input.content);
      if (filtered.kept === 0) {
        return {
          meta: {
            outcome: "noop" as const,
            title: existing.title,
            docId: exact.id,
            dropped: filtered.dropped,
            sources,
          },
          content: existing.content,
          docId: exact.id,
          reason: "noop" as const,
          text:
            `主题页《${existing.title}》已经有这段内容了（${filtered.dropped} 段重复已跳过，没有写入）。` +
            `不要再调用一次重复整理；把本次真正的新结论讲给用户即可。`,
        } satisfies UpsertTxResult;
      }

      const doc = createDoc({
        id: exact.id,
        title: existing.title,
        content: appendSection(existing.content, filtered.content),
        inbox: existing.inbox,
        sourceMessageIds: parseMessageIds(existing.sourceMessageIds),
        // 引用取并集：同一主题页多轮整理，源文档集合只增不减——
        // 这列是 P2 体检查"引用的源文档已删除"的数据源。
        sourceDocIds: unionIds(parseStringArray(existing.sourceDocIds ?? "[]"), sourceDocIds),
      });
      const beforeSourceIds = parseStringArray(existing.sourceDocIds ?? "[]");
      const afterSourceIds = unionIds(beforeSourceIds, sourceDocIds);
      const write = docWriteData(doc);
      const { id: _omit, ...updateData } = write;
      await tx.document.update({ where: { id: exact.id }, data: updateData });
      // 关系层双写（R2）：与 sourceDocIds 同事务对齐；auto 名册原样保留。
      await syncDocumentSources(
        tx,
        exact.id,
        afterSourceIds,
        parseStringArray(existing.autoSourceDocIds ?? "[]"),
        "compile",
      );

      const conflictNote =
        filtered.conflicts.length > 0
          ? `发现 ${filtered.conflicts.length} 处疑似矛盾，已在段末标「待确认」，没有覆盖原结论；`
          : "";
      return {
        meta: {
          outcome: "merged" as const,
          title: existing.title,
          docId: exact.id,
          kept: filtered.kept,
          dropped: filtered.dropped,
          sources,
          conflicts: filtered.conflicts.length,
        },
        content: doc.content,
        docId: exact.id,
        reason: "merged" as const,
        ...(existing.inbox
          ? {}
          : {
              topicUpdate: {
                before: {
                  title: existing.title,
                  content: existing.content,
                  sourceDocIds: beforeSourceIds,
                },
                after: {
                  title: existing.title,
                  content: doc.content,
                  sourceDocIds: afterSourceIds,
                },
              },
            }),
        text:
          `已把整理内容并入主题页《${existing.title}》${existing.inbox ? "（目前是收件箱草稿）" : ""}：` +
          `新增 ${filtered.kept} 段、跳过 ${filtered.dropped} 段重复。${conflictNote}` +
          `用一两句话告诉用户整理了什么即可，不要在正文里复述整理后的全文。`,
      } satisfies UpsertTxResult;
    }

    const doc = createDoc({
      title: page,
      content: input.content.trim(),
      inbox: true,
      sourceConversationId: ctx.conversationId || undefined,
      sourceDocIds,
    });
    const created = await tx.document.create({
      data: { ...docWriteData(doc), ownerId: ctx.ownerId, docKind: TOPIC_DOC_KIND },
      select: { id: true },
    });
    // 关系层双写（R2）：新建主题页的来源行与文档同事务落下。
    await syncDocumentSources(tx, created.id, sourceDocIds, [], "compile");
    const conflicts = filterDuplicateParagraphs("", doc.content).conflicts.length;

    return {
      meta: {
        outcome: "created" as const,
        title: page,
        docId: created.id,
        sources,
        conflicts,
      },
      content: doc.content,
      docId: created.id,
      reason: "created" as const,
      text:
        `已新建主题页《${page}》并写入整理内容（收件箱草稿，用户在文档区确认后才转正）。` +
        (conflicts > 0 ? `其中 ${conflicts} 处疑似矛盾已标「待确认」。` : "") +
        `用一两句话告诉用户整理了什么、存进了哪篇主题页草稿，不要复述全文。`,
    } satisfies UpsertTxResult;
  });

  // 事务外：双链派生表重算（独立表，失败静默不挡正文——既有规矩）。
  if (result.docId && result.content) {
    await syncDocumentLinks(result.docId, ctx.ownerId, result.content).catch(() => null);
    // 索引页跟着主题页走（P1-1）：草稿不改变已发布主题集合，ensure 内部会判 unchanged。
    if (result.meta.outcome === "created" || result.meta.outcome === "merged") {
      await ensureIndexPage(ctx.ownerId);
    }
  }
  if (result.topicUpdate && result.docId) {
    await recordContentUpdate({
      ownerId: ctx.ownerId,
      documentId: result.docId,
      docKind: TOPIC_DOC_KIND,
      inbox: false,
      before: result.topicUpdate.before,
      after: result.topicUpdate.after,
      via: "agent_tool",
      actorId: ctx.ownerId,
    });
  }

  logEvent("wiki.ingest", {
    reason: result.reason,
    outcome: result.meta.outcome,
    docId: result.docId?.slice(0, 8),
    kept: result.meta.kept,
    dropped: result.meta.dropped,
    conflicts: result.meta.conflicts,
    sources,
  });

  return { text: result.text, meta: result.meta };
}
