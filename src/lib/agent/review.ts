import { buildSearchText } from "@/lib/search/tokenize";
import { scheduleSemantics } from "@/lib/context/semantics";
import { prisma } from "@/lib/db";
import { deriveDocumentBlocks, docWriteData, parseStringArray } from "@/lib/db-mappers";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { AGENT_WRITABLE_DOC_KINDS, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { notifyActivity } from "@/lib/documents/activity";
import { createDoc } from "@/lib/documents/types";
import { parseTags, reconcileManualTagEdit } from "@/lib/documents/tags";
import { logEvent } from "@/lib/observability";
import { autoMergeOwner } from "@/lib/wiki/auto-merge";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";
import { ensureIndexPage } from "@/lib/wiki/ensure-index";
import { recordContentUpdate, recordDocumentCreated } from "@/lib/wiki/updates-record";
import {
  applyNavigationPlanInTx,
  autoPlaceUnplacedTopics,
  createWikiIndexInTx,
} from "@/lib/wiki/index-navigation";
import { notifyMembership } from "./compile-signal";
import {
  extractDocIdRefs,
  filterVisibleSourceIds,
  unionSourceDocIds,
} from "@/lib/wiki/sources";

import {
  MAX_EDIT_CONTENT,
  MAX_NEW_DOC_CONTENT,
  mergeRelatedSection,
  mergeTags,
  normalizeTag,
  parseProposalPayload,
  type EditPayload,
  type LinkSuggestionsPayload,
  type MovePayload,
  type NewDocPayload,
  type TagsPayload,
  type WikiStructurePayload,
} from "./proposals";
import {
  LOW_RISK_PROPOSAL_KINDS,
  isRejectReason,
  type ProposalKind,
  type RejectReason,
} from "./types";

/**
 * 提案签收（docs/05-对话与Agent/Agent编排方案.md §7，A1）。
 *
 * 三条不变量：
 *   1. **先抢占再落库**——所有接受动作在事务内 `updateMany where status=pending`，
 *      抢不到 = 已被处理（防双击 / 双标签页双建文档）；
 *   2. **接受时再验一次权限与存在性**（方案 §九-2）：提案生成后被撤权或目标文档
 *      被删 → 拒绝应用，提案标 stale（不是 500，也不是静默成功）；
 *   3. **低风险才允许批量**（tags / move）；new_doc 必须逐条预览——"审阅即转正"
 *      的代价，不能让人闭眼把幻觉批量入库（方案 §7.2）。
 *
 * 刻意不 import next/headers（HttpError 在 session.ts）：这个文件要能被
 * scripts/ 下的冒烟探针直接用，错误用带 status 的 ReviewError 表达，
 * API 路由负责映射成 HTTP。
 */

export class ReviewError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface ReviewOutcome {
  status: "accepted" | "stale";
  docId?: string;
  /** wiki_structure 签收时新建的索引文档 id（路由据此触发导语生成）。 */
  createdIndexIds?: string[];
}

/**
 * 「就地编辑后接受」（B2）：审阅时直接改标题 / 正文再签收。
 * 只对 new_doc / edit_doc 生效——标签与移动没有可编辑的正文。
 */
export interface ProposalEdits {
  title?: string;
  content?: string;
}

/** 接受一条提案；目标失效时返回 stale 而不是抛错（stale 是合法终态）。 */
export async function acceptProposal(
  proposalId: string,
  ownerId: string,
  edits?: ProposalEdits,
): Promise<ReviewOutcome> {
  const proposal = await prisma.agentProposal.findUnique({
    where: { id: proposalId },
  });
  if (!proposal || proposal.ownerId !== ownerId) {
    throw new ReviewError(404, "提案不存在");
  }
  if (proposal.status !== "pending") {
    throw new ReviewError(409, `提案已处理过（${proposal.status}），不能重复签收`);
  }

  // 每条签收出口都过一遍任务收尾：最后一条待签收提案处理完 → 任务进 done。
  // 不这么做，任务会永远挂在"进行中"（用户侧看到的是"签收了还不结束"）。
  const taskId = proposal.taskId;
  const reviewed = async (outcome: ReviewOutcome): Promise<ReviewOutcome> => {
    await closeTaskIfReviewed(taskId);
    return outcome;
  };

  const payload = parseProposalPayload(proposal.kind, proposal.payload);
  if (!payload) {
    throw new ReviewError(422, "提案内容已损坏，无法应用——请拒绝它并重跑任务");
  }
  const ageMs = Date.now() - proposal.createdAt.getTime();

  if (proposal.kind === "new_doc" || proposal.kind === "merge") {
    const p = payload as NewDocPayload;
    // 就地编辑后接受：标题 / 正文可改，其余（标签、来源、类型）沿提案。
    const title = (edits?.title ?? p.title).trim();
    const content = edits?.content ?? p.content;
    if (!title) throw new ReviewError(422, "标题不能为空");
    if (title.length > 60) throw new ReviewError(422, "标题过长（上限 60 字）");
    if (!content.trim()) throw new ReviewError(422, "正文不能为空");
    if (content.length > MAX_NEW_DOC_CONTENT) {
      throw new ReviewError(422, `正文过长（上限 ${MAX_NEW_DOC_CONTENT} 字）`);
    }
    const edited = title !== p.title || content !== p.content;
    // docKind 落库前再校验一次（主流程审查 M3）：历史 payload 可能来自旧 schema
    // （z.string()），非法值降级为「不写类型」并留痕，不整条拒绝。
    const proposedKind = p.docKind;
    const docKind =
      proposedKind && (AGENT_WRITABLE_DOC_KINDS as readonly string[]).includes(proposedKind)
        ? proposedKind
        : "";
    if (proposedKind && docKind === "") {
      logEvent("agent.proposal.docKind_dropped", {
        kind: proposal.kind,
        docKind: proposedKind.slice(0, 20),
      });
    }
    const doc = createDoc({
      title,
      content,
      // 拍板 ②：审阅即转正——接受后直接建正式文档，不再进草稿区。
      inbox: false,
      tags: p.tags.map(normalizeTag).filter(Boolean),
      sourceDocIds: p.sourceDocIds,
    });
    const created = await prisma.$transaction(async (tx) => {
      const claimed = await tx.agentProposal.updateMany({
        where: { id: proposal.id, status: "pending" },
        data: { status: "accepted", reviewedAt: new Date(), editedAtReview: edited },
      });
      if (claimed.count === 0) throw new ReviewError(409, "提案已被处理过");
      const row = await tx.document.create({
        data: { ...docWriteData(doc), ownerId, docKind },
        select: { id: true },
      });
      // 版本「AI 提案转正」（拍板 ②）：与定稿快照同口径，写进版本抽屉。
      await tx.documentRevision.create({
        data: {
          documentId: row.id,
          content: doc.content,
          blocks: deriveDocumentBlocks(doc.content),
          note: edited ? "AI 提案转正（人工编辑）" : "AI 提案转正",
          authorId: ownerId,
        },
      });
      await tx.agentProposal.update({
        where: { id: proposal.id },
        data: { appliedDocId: row.id },
      });
      return row;
    });
    // 事务外的派生：语义排程 / 双链重算（与 POST /api/documents 的直写路径同款）。
    scheduleSemantics(created.id, 0);
    await syncDocumentLinks(created.id, ownerId, doc.content);
    // 主题页落库后：先把已存在的同标签文档确定性补进来源（覆盖「先有文档后建主题」），
    // 再重建索引页——顺序反了索引里的来源数会少算这一批。
    if (docKind === TOPIC_DOC_KIND) {
      await autoMergeOwner(ownerId).catch(() => 0);
      // 自动归位：只进**已有**同名 / originKey 索引，无匹配留未归入（不建索引）。
      // 先归位再重建快照，目录顺序才和树一致。
      await autoPlaceUnplacedTopics({
        ownerId,
        documentIds: [created.id],
        actorId: ownerId,
      });
      await ensureIndexPage(ownerId);
    }
    // L0 归属（B5）：只判定 + 记日志，不写来源；主题页本身不参与。
    if (docKind !== TOPIC_DOC_KIND) notifyMembership(ownerId, created.id, "proposal");
    await recordDocumentCreated({
      ownerId,
      documentId: created.id,
      docKind,
      channel: "proposal",
      actorId: ownerId,
    });
    logEvent("agent.proposal.accepted", { kind: proposal.kind, ageMs });
    return reviewed({ status: "accepted", docId: created.id });
  }

  if (proposal.kind === "tag_suggestions") {
    const p = payload as TagsPayload;
    const doc = await loadEditableDoc(ownerId, proposal.targetDocId);
    if (!doc) {
      await markStale(proposal.id, proposal.kind);
      return reviewed({ status: "stale" });
    }
    // 签收提案 = 人对标签的一次编辑：归一 + 维护拒绝名单（删掉的 AI 标签不再自动加回）。
    const currentTags = parseTags(doc.tags);
    const { tags, rejected } = reconcileManualTagEdit({
      current: currentTags,
      next: mergeTags(currentTags, p.add, p.remove),
      aiTags: parseTags(doc.aiTags),
      rejected: parseTags(doc.tagRejected),
    });
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.agentProposal.updateMany({
        where: { id: proposal.id, status: "pending" },
        data: { status: "accepted", reviewedAt: new Date() },
      });
      if (claimed.count === 0) throw new ReviewError(409, "提案已被处理过");
      await tx.document.update({
        where: { id: doc.id },
        data: {
          tags: JSON.stringify(tags),
          // 拒绝名单与 tags 一起落库：删掉的 AI 标签不再被下一轮生成加回来。
          tagRejected: JSON.stringify(rejected),
          // 标签进检索列：只改 tags 不重算 searchText 会出现"加了标签却搜不到"。
          searchText: buildSearchText({
            title: doc.title,
            content: doc.content,
            summary: doc.summary,
            tags,
          }),
        },
      });
      await tx.agentProposal.update({
        where: { id: proposal.id },
        data: { appliedDocId: doc.id },
      });
    });
    notifyMembership(ownerId, doc.id, "tags");
    logEvent("agent.proposal.accepted", { kind: proposal.kind, ageMs });
    return reviewed({ status: "accepted", docId: doc.id });
  }

  if (proposal.kind === "move") {
    const p = payload as MovePayload;
    const doc = await loadEditableDoc(ownerId, proposal.targetDocId);
    if (!doc) {
      await markStale(proposal.id, proposal.kind);
      return reviewed({ status: "stale" });
    }
    if (p.folderId) {
      const folder = await prisma.folder.findFirst({
        where: { id: p.folderId, ownerId },
        select: { id: true },
      });
      if (!folder) {
        // 目录被删了：提案永远无法按原意应用，标 stale 而不是报 500 留个死提案。
        await markStale(proposal.id, proposal.kind);
        return reviewed({ status: "stale" });
      }
    }
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.agentProposal.updateMany({
        where: { id: proposal.id, status: "pending" },
        data: { status: "accepted", reviewedAt: new Date() },
      });
      if (claimed.count === 0) throw new ReviewError(409, "提案已被处理过");
      await tx.document.update({
        where: { id: doc.id },
        data: { folderId: p.folderId },
      });
      await tx.agentProposal.update({
        where: { id: proposal.id },
        data: { appliedDocId: doc.id },
      });
    });
    logEvent("agent.proposal.accepted", { kind: proposal.kind, ageMs });
    return reviewed({ status: "accepted", docId: doc.id });
  }

  if (proposal.kind === "edit_doc") {
    const p = payload as EditPayload;
    const doc = await loadEditableDoc(ownerId, proposal.targetDocId);
    if (!doc) {
      await markStale(proposal.id, proposal.kind);
      return reviewed({ status: "stale" });
    }
    // 并发复验（方案 §7.2）：提案基于的版本 ≠ 当前版本 → stale，
    // 提示用户基于最新版重跑任务。与 PATCH 的 409 同一语义，只是出口不同。
    const base = proposal.baseUpdatedAt === null ? null : Number(proposal.baseUpdatedAt);
    if (base !== null && doc.updatedAt.getTime() !== base) {
      await markStale(proposal.id, proposal.kind);
      return reviewed({ status: "stale" });
    }
    const proposedTitle = p.title ?? doc.title;
    const newTitle = (edits?.title ?? proposedTitle).trim();
    const newContent = edits?.content ?? p.newContent;
    if (!newTitle) throw new ReviewError(422, "标题不能为空");
    if (newTitle.length > 120) throw new ReviewError(422, "标题过长（上限 120 字）");
    if (!newContent.trim()) throw new ReviewError(422, "正文不能为空");
    if (newContent.length > MAX_EDIT_CONTENT) {
      throw new ReviewError(422, `正文过长（上限 ${MAX_EDIT_CONTENT} 字）`);
    }
    const edited = newTitle !== proposedTitle || newContent !== p.newContent;
    if (newContent === doc.content && newTitle === doc.title) {
      // 提案的目标状态已经是现状（别处先改到位了）：没有可应用的改动。
      await markStale(proposal.id, proposal.kind);
      return reviewed({ status: "stale" });
    }
    const outcome = await applyContentProposal({
      proposalId: proposal.id,
      kind: proposal.kind,
      doc,
      newTitle,
      newContent,
      reviewerId: ownerId,
      edited,
      declaredSourceDocIds: p.sourceDocIds,
    });
    logEvent("agent.proposal.accepted", { kind: proposal.kind, ageMs });
    return reviewed(outcome);
  }

  if (proposal.kind === "link_suggestions") {
    const p = payload as LinkSuggestionsPayload;
    const doc = await loadEditableDoc(ownerId, proposal.targetDocId);
    if (!doc) {
      await markStale(proposal.id, proposal.kind);
      return reviewed({ status: "stale" });
    }
    const merged = mergeRelatedSection(doc.content, p.links);
    if (!merged) {
      // 全部链接都已在正文里（别人先链过 / 重复签收）：没有可追加的内容。
      await markStale(proposal.id, proposal.kind);
      return reviewed({ status: "stale" });
    }
    const outcome = await applyContentProposal({
      proposalId: proposal.id,
      kind: proposal.kind,
      doc,
      newTitle: doc.title,
      newContent: merged,
      reviewerId: ownerId,
      edited: false,
    });
    logEvent("agent.proposal.accepted", { kind: proposal.kind, ageMs });
    return reviewed(outcome);
  }

  if (proposal.kind === "wiki_structure") {
    const p = payload as WikiStructurePayload;
    // 结构调整是「一条提案 = 一批动作」：认领、建索引、移动全在一个事务里，
    // 任何一条动作失败都不能让提案处于"已接受但没落库"的状态。
    const skipped: Array<{ label: string; reason: string }> = [];
    const createdIndexIds: string[] = [];
    let applied = 0;
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.agentProposal.updateMany({
        where: { id: proposal.id, status: "pending" },
        data: { status: "accepted", reviewedAt: new Date() },
      });
      if (claimed.count === 0) throw new ReviewError(409, "提案已被处理过");

      for (const create of p.creates) {
        const created = await createWikiIndexInTx(tx, {
          ownerId,
          title: create.title,
          parentId: create.parentId,
          source: "agent_proposal",
          actorId: ownerId,
        });
        if (created.ok) {
          applied += 1;
          createdIndexIds.push(created.documentId);
        } else {
          skipped.push({ label: `新建《${create.title}》`, reason: created.reason });
        }
      }

      if (p.moves.length > 0) {
        const result = await applyNavigationPlanInTx(tx, {
          ownerId,
          placements: p.moves,
          source: "agent_proposal",
          actorId: ownerId,
        });
        applied += result.placed.length;
        for (const item of result.skipped) {
          skipped.push({ label: item.documentId, reason: item.reason });
        }
      }

      // 全军覆没（例如全部锁定 / 父级已删）：不假装成功，回滚认领让人重新生成。
      if (applied === 0) {
        throw new ReviewError(
          422,
          `提案里的调整都无法应用：${skipped.map((item) => `${item.label}（${item.reason}）`).join("；")}`,
        );
      }
    });
    // 结构调整后目录顺序可能整体变化：重建《知识库索引》快照（与手动调整同一出口）。
    await ensureIndexPage(ownerId);
    logEvent("agent.proposal.accepted", {
      kind: proposal.kind,
      ageMs,
      moves: p.moves.length,
      creates: p.creates.length,
      skipped: skipped.length,
    });
    return reviewed({ status: "accepted", createdIndexIds });
  }

  throw new ReviewError(422, `该提案类型（${proposal.kind}）暂不支持签收`);
}

/**
 * 拒绝一条提案（B2：原因结构化，可聚合）。
 *
 * `input` 兼容旧的自由文本（冒烟脚本仍传字符串）：
 *   - 字符串 → 当作 note，只进事件不进库；
 *   - 对象 → reason 是固定枚举，落 `rejectReason`（用于"拒绝原因 → 改提示词"的闭环）。
 */
export interface RejectInput {
  reason?: RejectReason;
  note?: string;
}

export async function rejectProposal(
  proposalId: string,
  ownerId: string,
  input?: RejectInput | string,
): Promise<{ status: "rejected" }> {
  const normalized: RejectInput =
    typeof input === "string" ? { note: input } : (input ?? {});
  const proposal = await prisma.agentProposal.findUnique({
    where: { id: proposalId },
    select: { id: true, ownerId: true, kind: true, status: true, createdAt: true, taskId: true },
  });
  if (!proposal || proposal.ownerId !== ownerId) {
    throw new ReviewError(404, "提案不存在");
  }
  const done = await prisma.agentProposal.updateMany({
    where: { id: proposalId, status: "pending" },
    data: {
      status: "rejected",
      reviewedAt: new Date(),
      rejectReason: normalized.reason ?? null,
    },
  });
  if (done.count === 0) {
    throw new ReviewError(409, "提案已被处理过，不能重复拒绝");
  }
  const note = normalized.note?.trim();
  logEvent("agent.proposal.rejected", {
    kind: proposal.kind,
    ageMs: Date.now() - proposal.createdAt.getTime(),
    ...(normalized.reason && isRejectReason(normalized.reason)
      ? { reason: normalized.reason }
      : {}),
    ...(note ? { note: note.slice(0, 120) } : {}),
  });
  await closeTaskIfReviewed(proposal.taskId);
  return { status: "rejected" };
}

/**
 * 签收收尾：任务的最后一条待签收提案处理完 → awaiting_review 收进 done。
 * 接受 / 拒绝 / stale 三个出口共用；还有 pending 就不动任务——
 * 任务台只在"全部处理完"时归档，不给人一个永远进行中的幽灵任务。
 * 只对 awaiting_review 生效：任务还在跑（running）时提前签收不会误关。
 */
export async function closeTaskIfReviewed(taskId: string): Promise<void> {
  const pending = await prisma.agentProposal.count({
    where: { taskId, status: "pending" },
  });
  if (pending > 0) return;
  const settled = await prisma.agentTask.updateMany({
    where: { id: taskId, status: "awaiting_review" },
    data: { status: "done", finishedAt: new Date() },
  });
  if (settled.count > 0) {
    logEvent("agent.task.reviewed", { taskId: taskId.slice(0, 8) });
  }
}

export interface BatchResult {
  id: string;
  status: "accepted" | "stale" | "error";
  docId?: string;
  error?: string;
}

/** 批量接受：只允许低风险类型（tags / move / links），其余一律 422。 */
export async function batchAcceptProposals(
  ids: string[],
  ownerId: string,
): Promise<BatchResult[]> {
  const deduped = [...new Set(ids.filter((id) => typeof id === "string" && id))];
  if (deduped.length === 0) throw new ReviewError(422, "没有要接受的提案");
  if (deduped.length > 50) throw new ReviewError(422, "一次最多批量接受 50 条提案");
  const unique = deduped;

  const rows = await prisma.agentProposal.findMany({
    where: { id: { in: unique }, ownerId },
    select: { id: true, kind: true },
  });
  if (rows.length === 0) throw new ReviewError(404, "提案不存在");
  const risky = rows.filter(
    (row) => !LOW_RISK_PROPOSAL_KINDS.includes(row.kind as ProposalKind),
  );
  if (risky.length > 0) {
    throw new ReviewError(
      422,
      "只有标签、移动与相关主题提案支持批量接受；新建与编辑类提案必须逐条预览",
    );
  }

  const results: BatchResult[] = [];
  for (const row of rows) {
    try {
      const outcome = await acceptProposal(row.id, ownerId);
      results.push({ id: row.id, ...outcome });
    } catch (e) {
      results.push({
        id: row.id,
        status: "error",
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return results;
}

/* ------------------------------ 内部 ------------------------------ */

/** 目标文档按 edit 角色可见（owner 永远顶格）；不存在 = 提案失效。 */
async function loadEditableDoc(ownerId: string, docId: string | null) {
  if (!docId) return null;
  const visibility = await loadVisibility(ownerId);
  return prisma.document.findFirst({
    where: { AND: [{ id: docId }, docVisibleWhere(visibility, "edit")] },
    select: {
      id: true,
      title: true,
      content: true,
      summary: true,
      tags: true,
      // 标签签收要判断"删掉的标签是不是 AI 建议过"（拒绝名单），并写回 tagRejected。
      aiTags: true,
      tagRejected: true,
      docKind: true,
      inbox: true,
      // 来源声明：edit_doc 签收时与新增来源求并集（主题页编译一致性 P0-1）。
      sourceDocIds: true,
      ownerId: true,
      updatedAt: true,
    },
  });
}

/**
 * edit_doc / link_suggestions 共用的正文落库：抢占 → 更新正文（+标题/+来源）→
 * 版本快照「AI 提案转正」→ 事务外派生（语义排程 / 双链重算 / 活动流）。
 * 与 PATCH 写路径同款（docWriteData 的派生列在这里手算，因为标题可能同时变）。
 */
async function applyContentProposal(input: {
  proposalId: string;
  kind: string;
  doc: {
    id: string;
    title: string;
    content: string;
    ownerId: string;
    summary: string;
    tags: string;
    docKind: string;
    inbox: boolean;
    sourceDocIds: string;
  };
  newTitle: string;
  newContent: string;
  reviewerId: string;
  /** 接受时是否被用户就地编辑过（质量信号）。 */
  edited: boolean;
  /** 提案里声明的新增来源（仅 edit_doc 有；签收时仍会可见性过滤）。 */
  declaredSourceDocIds?: readonly string[];
}): Promise<ReviewOutcome> {
  const blocks = deriveDocumentBlocks(input.newContent);
  const searchText = buildSearchText({
    title: input.newTitle,
    content: input.newContent,
    summary: input.doc.summary,
    tags: parseStringArray(input.doc.tags),
  });
  const sourceDocIds = await resolveNextSourceDocIds({
    reviewerId: input.reviewerId,
    doc: input.doc,
    newContent: input.newContent,
    declared: input.declaredSourceDocIds ?? [],
  });
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.agentProposal.updateMany({
      where: { id: input.proposalId, status: "pending" },
      data: {
        status: "accepted",
        reviewedAt: new Date(),
        editedAtReview: input.edited,
      },
    });
    if (claimed.count === 0) throw new ReviewError(409, "提案已被处理过");
    await tx.document.update({
      where: { id: input.doc.id },
      data: {
        title: input.newTitle,
        content: input.newContent,
        blocks,
        searchText,
        // 没有新增来源就不写这一列：只增不减，不用空并集覆盖既有声明。
        ...(sourceDocIds ? { sourceDocIds: JSON.stringify(sourceDocIds) } : {}),
      },
    });
    await tx.documentRevision.create({
      data: {
        documentId: input.doc.id,
        content: input.newContent,
        blocks,
        note: input.edited ? "AI 提案转正（人工编辑）" : "AI 提案转正",
        authorId: input.reviewerId,
      },
    });
    await tx.agentProposal.update({
      where: { id: input.proposalId },
      data: { appliedDocId: input.doc.id },
    });
  });
  // 事务外派生（与 PATCH 一致）：语义重生成 + 双链重算（按文档 owner 的库解析标题）。
  scheduleSemantics(input.doc.id, 0);
  await syncDocumentLinks(input.doc.id, input.doc.ownerId, input.newContent);
  // 索引页跟着主题页走（P1-1）：主题页正文被签收改动后重建目录。
  if (input.doc.docKind === TOPIC_DOC_KIND) await ensureIndexPage(input.doc.ownerId);
  const beforeSources = parseStringArray(input.doc.sourceDocIds);
  await recordContentUpdate({
    ownerId: input.doc.ownerId,
    documentId: input.doc.id,
    docKind: input.doc.docKind,
    inbox: input.doc.inbox,
    before: { title: input.doc.title, content: input.doc.content, sourceDocIds: beforeSources },
    after: {
      title: input.newTitle,
      content: input.newContent,
      sourceDocIds: sourceDocIds ?? beforeSources,
    },
    via: "proposal",
    proposalKind:
      input.kind === "edit_doc"
        ? "edit_doc"
        : input.kind === "link_suggestions"
          ? "link_suggestions"
          : undefined,
    actorId: input.reviewerId,
  });
  // 活动流合流（方案 §M6.3）：改的是别人的共享文档 → 通知 owner（与 PATCH 同款）。
  if (input.doc.ownerId !== input.reviewerId) {
    await notifyActivity({
      type: "edit",
      documentId: input.doc.id,
      actorId: input.reviewerId,
      targetId: input.doc.ownerId,
      payload: { docTitle: input.newTitle },
    });
  }
  return { status: "accepted", docId: input.doc.id };
}

/**
 * 签收时的来源声明并集（主题页编译一致性 P0-1）。
 *
 * 三个来源合并：现有声明 ∪ 提案声明 ∪ 正文里 `[doc_x]` 引用（仅 synthesis）。
 * 后者是服务端兜底：模型并入主题页时经常漏传 sourceDocIds，但正文里已经写了引用；
 * 不解析就会继续出现「正文更新了、来源数 / 知识树没变」。
 *
 * 只做加法：没有任何新增时返回 null，调用方不写该列——既有声明永远不被覆盖。
 * 新增 id 一律过可见性：编造、已删除、已撤权的引用不进声明层。
 */
async function resolveNextSourceDocIds(input: {
  reviewerId: string;
  doc: { id: string; docKind: string; sourceDocIds: string };
  newContent: string;
  declared: readonly string[];
}): Promise<string[] | null> {
  const existing = parseStringArray(input.doc.sourceDocIds);
  const referenced = input.doc.docKind === TOPIC_DOC_KIND ? extractDocIdRefs(input.newContent) : [];
  const known = new Set(existing);
  const candidates = [...new Set([...input.declared, ...referenced])].filter(
    (id) => id !== input.doc.id && !known.has(id),
  );
  if (candidates.length === 0) return null;
  const visible = await filterVisibleSourceIds(input.reviewerId, candidates);
  if (visible.length === 0) return null;
  return unionSourceDocIds(existing, visible);
}

/** 把 pending 提案标 stale（原子；抢不到说明已被别人处理 → 409）。 */
async function markStale(id: string, kind: string): Promise<void> {
  const done = await prisma.agentProposal.updateMany({
    where: { id, status: "pending" },
    data: { status: "stale", reviewedAt: new Date() },
  });
  if (done.count === 0) throw new ReviewError(409, "提案已被处理过");
  logEvent("agent.proposal.stale", { kind });
}
