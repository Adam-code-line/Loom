import { buildSearchText } from "@/lib/search/tokenize";
import { scheduleSemantics } from "@/lib/context/semantics";
import { prisma } from "@/lib/db";
import { deriveDocumentBlocks, docWriteData, parseStringArray } from "@/lib/db-mappers";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { notifyActivity } from "@/lib/documents/activity";
import { createDoc } from "@/lib/documents/types";
import { logEvent } from "@/lib/observability";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";

import {
  mergeRelatedSection,
  mergeTags,
  normalizeTag,
  parseProposalPayload,
  type EditPayload,
  type LinkSuggestionsPayload,
  type MovePayload,
  type NewDocPayload,
  type TagsPayload,
} from "./proposals";
import { LOW_RISK_PROPOSAL_KINDS, type ProposalKind } from "./types";

/**
 * 提案签收（docs/Agent编排方案.md §7，A1）。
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
}

/** 接受一条提案；目标失效时返回 stale 而不是抛错（stale 是合法终态）。 */
export async function acceptProposal(
  proposalId: string,
  ownerId: string,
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

  if (proposal.kind === "new_doc") {
    const p = payload as NewDocPayload;
    const doc = createDoc({
      title: p.title,
      content: p.content,
      // 拍板 ②：审阅即转正——接受后直接建正式文档，不再进草稿区。
      inbox: false,
      tags: p.tags.map(normalizeTag).filter(Boolean),
      sourceDocIds: p.sourceDocIds,
    });
    const created = await prisma.$transaction(async (tx) => {
      const claimed = await tx.agentProposal.updateMany({
        where: { id: proposal.id, status: "pending" },
        data: { status: "accepted", reviewedAt: new Date() },
      });
      if (claimed.count === 0) throw new ReviewError(409, "提案已被处理过");
      const row = await tx.document.create({
        data: { ...docWriteData(doc), ownerId, docKind: p.docKind ?? "" },
        select: { id: true },
      });
      // 版本「AI 提案转正」（拍板 ②）：与定稿快照同口径，写进版本抽屉。
      await tx.documentRevision.create({
        data: {
          documentId: row.id,
          content: doc.content,
          blocks: deriveDocumentBlocks(doc.content),
          note: "AI 提案转正",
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
    const merged = mergeTags(parseStringArray(doc.tags), p.add, p.remove);
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.agentProposal.updateMany({
        where: { id: proposal.id, status: "pending" },
        data: { status: "accepted", reviewedAt: new Date() },
      });
      if (claimed.count === 0) throw new ReviewError(409, "提案已被处理过");
      await tx.document.update({
        where: { id: doc.id },
        data: {
          tags: JSON.stringify(merged),
          // 标签进检索列：只改 tags 不重算 searchText 会出现"加了标签却搜不到"。
          searchText: buildSearchText({
            title: doc.title,
            content: doc.content,
            summary: doc.summary,
            tags: merged,
          }),
        },
      });
      await tx.agentProposal.update({
        where: { id: proposal.id },
        data: { appliedDocId: doc.id },
      });
    });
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
    const newTitle = p.title ?? doc.title;
    if (p.newContent === doc.content && newTitle === doc.title) {
      // 提案的目标状态已经是现状（别处先改到位了）：没有可应用的改动。
      await markStale(proposal.id, proposal.kind);
      return reviewed({ status: "stale" });
    }
    const outcome = await applyContentProposal({
      proposalId: proposal.id,
      kind: proposal.kind,
      doc,
      newTitle,
      newContent: p.newContent,
      reviewerId: ownerId,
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
    });
    logEvent("agent.proposal.accepted", { kind: proposal.kind, ageMs });
    return reviewed(outcome);
  }

  throw new ReviewError(422, `该提案类型（${proposal.kind}）暂不支持签收`);
}

/** 拒绝一条提案（reason 可选，只记结构不记正文）。 */
export async function rejectProposal(
  proposalId: string,
  ownerId: string,
  reason?: string,
): Promise<{ status: "rejected" }> {
  const proposal = await prisma.agentProposal.findUnique({
    where: { id: proposalId },
    select: { id: true, ownerId: true, kind: true, status: true, createdAt: true, taskId: true },
  });
  if (!proposal || proposal.ownerId !== ownerId) {
    throw new ReviewError(404, "提案不存在");
  }
  const done = await prisma.agentProposal.updateMany({
    where: { id: proposalId, status: "pending" },
    data: { status: "rejected", reviewedAt: new Date() },
  });
  if (done.count === 0) {
    throw new ReviewError(409, "提案已被处理过，不能重复拒绝");
  }
  logEvent("agent.proposal.rejected", {
    kind: proposal.kind,
    ageMs: Date.now() - proposal.createdAt.getTime(),
    ...(reason ? { reason: reason.slice(0, 120) } : {}),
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

/** 批量接受：只允许低风险类型（tags / move），其余一律 422。 */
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
      "只有标签与移动提案支持批量接受；新建与编辑类提案必须逐条预览",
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
      ownerId: true,
      updatedAt: true,
    },
  });
}

/**
 * edit_doc / link_suggestions 共用的正文落库：抢占 → 更新正文（+标题）→
 * 版本快照「AI 提案转正」→ 事务外派生（语义排程 / 双链重算 / 活动流）。
 * 与 PATCH 写路径同款（docWriteData 的派生列在这里手算，因为标题可能同时变）。
 */
async function applyContentProposal(input: {
  proposalId: string;
  kind: string;
  doc: { id: string; title: string; ownerId: string; summary: string; tags: string };
  newTitle: string;
  newContent: string;
  reviewerId: string;
}): Promise<ReviewOutcome> {
  const blocks = deriveDocumentBlocks(input.newContent);
  const searchText = buildSearchText({
    title: input.newTitle,
    content: input.newContent,
    summary: input.doc.summary,
    tags: parseStringArray(input.doc.tags),
  });
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.agentProposal.updateMany({
      where: { id: input.proposalId, status: "pending" },
      data: { status: "accepted", reviewedAt: new Date() },
    });
    if (claimed.count === 0) throw new ReviewError(409, "提案已被处理过");
    await tx.document.update({
      where: { id: input.doc.id },
      data: { title: input.newTitle, content: input.newContent, blocks, searchText },
    });
    await tx.documentRevision.create({
      data: {
        documentId: input.doc.id,
        content: input.newContent,
        blocks,
        note: "AI 提案转正",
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

/** 把 pending 提案标 stale（原子；抢不到说明已被别人处理 → 409）。 */
async function markStale(id: string, kind: string): Promise<void> {
  const done = await prisma.agentProposal.updateMany({
    where: { id, status: "pending" },
    data: { status: "stale", reviewedAt: new Date() },
  });
  if (done.count === 0) throw new ReviewError(409, "提案已被处理过");
  logEvent("agent.proposal.stale", { kind });
}
