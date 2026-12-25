import { scheduleSemantics } from "@/lib/context/semantics";
import { prisma } from "@/lib/db";
import { deriveDocumentBlocks, docWriteData } from "@/lib/db-mappers";
import { syncDocumentSources } from "@/lib/documents/sources";
import { TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { createDoc } from "@/lib/documents/types";
import { logEvent } from "@/lib/observability";
import { getAgentPrefs } from "@/lib/preferences/server";
import { autoMergeOwner } from "@/lib/wiki/auto-merge";
import { ensureIndexPage } from "@/lib/wiki/ensure-index";
import { autoPlaceUnplacedTopics } from "@/lib/wiki/index-navigation";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";
import { recordDocumentCreated } from "@/lib/wiki/updates-record";

import type { DuplicateTopicTarget } from "@/lib/wiki/topic-duplication";
import type { TopicTx } from "@/lib/wiki/topic-guard";

import { notifyMembership } from "./compile-signal";
import { normalizeTag } from "./proposals";
import { isAutoFileableReport } from "./reports";
import type { TaskKind } from "./types";

/**
 * 新文档落库的共享写路径（提案简化方案 §3/§4.5）：人工签收 new_doc / merge
 * 与内置报告自动入库共用同一份「建文档 + 版本快照 + 事务外派生」逻辑，
 * 保证两条路径的文档形态、版本记录、双链与更新流完全一致。
 *
 * 红线：自动入库只限 `daily_brief` / `lint_audit` 的固定报告（`reports.ts`），
 * 其它 new_doc 仍必须经提案签收。
 */

export interface NewDocDraft {
  title: string;
  content: string;
  tags: readonly string[];
  docKind: string;
  sourceDocIds: readonly string[];
}

export type FinalizeNewDocOutcome =
  | { status: "created"; docId: string }
  | { status: "conflict" };

/**
 * 事务内复检发现同源主题页：与「提案已被处理」的 conflict 区分开，
 * 调用方（review）据此映射成 409 + conflict 载荷，而不是标 stale。
 */
export class TopicDuplicateError extends Error {
  constructor(public readonly conflict: DuplicateTopicTarget) {
    super(`已存在同源主题页《${conflict.title}》`);
  }
}

export async function finalizeNewDoc(input: {
  ownerId: string;
  draft: NewDocDraft;
  revisionNote: string;
  /**
   * 来源会话（对话产出归属唯一口径）：任务报告 / 签收新建文档写发起任务的会话，
   * 让对话右栏「产出」与文档页「来源对话」与任务产出同源。
   */
  sourceConversationId?: string | null;
  /** 提案签收：事务内与文档创建一起抢占提案状态。 */
  claim?: { proposalId: string; edited: boolean };
  /**
   * 事务内重复复检（主题页专用）：返回非空表示拒绝创建。
   * 预检与创建之间可能有并发签收，只有事务里的二次查询才是硬约束。
   */
  conflictGuard?: (tx: TopicTx) => Promise<DuplicateTopicTarget | null>;
}): Promise<FinalizeNewDocOutcome> {
  const { ownerId, draft, revisionNote } = input;
  const doc = createDoc({
    title: draft.title,
    content: draft.content,
    // 审阅即转正：接受后直接建正式文档，不再进草稿区。
    inbox: false,
    tags: draft.tags.map(normalizeTag).filter(Boolean),
    sourceDocIds: [...draft.sourceDocIds],
    sourceConversationId: input.sourceConversationId ?? undefined,
  });
  const docKind = draft.docKind;
  const claim = input.claim;

  const createdId = await prisma.$transaction(async (tx) => {
    if (claim) {
      const result = await tx.agentProposal.updateMany({
        where: { id: claim.proposalId, status: "pending" },
        data: {
          status: "accepted",
          reviewedAt: new Date(),
          editedAtReview: claim.edited,
        },
      });
      if (result.count === 0) return null;
    }
    if (input.conflictGuard) {
      const duplicate = await input.conflictGuard(tx);
      if (duplicate) throw new TopicDuplicateError(duplicate);
    }
    const row = await tx.document.create({
      data: { ...docWriteData(doc), ownerId, docKind },
      select: { id: true },
    });
    // 关系层双写（R2）：报告 / 新文档的来源声明与正文同事务落关系表。
    const createdSources = doc.sourceDocIds ?? [];
    if (createdSources.length > 0) {
      await syncDocumentSources(tx, row.id, createdSources, [], "proposal");
    }
    // 版本快照：与定稿快照同口径，写进版本抽屉。
    await tx.documentRevision.create({
      data: {
        documentId: row.id,
        content: doc.content,
        blocks: deriveDocumentBlocks(doc.content),
        note: revisionNote,
        authorId: ownerId,
      },
    });
    if (claim) {
      await tx.agentProposal.update({
        where: { id: claim.proposalId },
        data: { appliedDocId: row.id },
      });
    }
    return row.id;
  });

  if (!createdId) return { status: "conflict" };

  // 事务外的派生：语义排程 / 双链重算（与 POST /api/documents 的直写路径同款）。
  scheduleSemantics(createdId, 0);
  await syncDocumentLinks(createdId, ownerId, doc.content);
  // 主题页落库后：先把已存在的同标签文档确定性补进来源（覆盖「先有文档后建主题」），
  // 再重建索引页——顺序反了索引里的来源数会少算这一批。
  if (docKind === TOPIC_DOC_KIND) {
    await autoMergeOwner(ownerId).catch(() => 0);
    // 自动归位：只进**已有**同名 / originKey 索引，无匹配留未归入（不建索引）。
    // 先归位再重建快照，目录顺序才和树一致。
    await autoPlaceUnplacedTopics({
      ownerId,
      documentIds: [createdId],
      actorId: ownerId,
    });
    await ensureIndexPage(ownerId);
  }
  // L0 归属（B5）：只判定 + 记日志，不写来源；主题页本身不参与。
  if (docKind !== TOPIC_DOC_KIND) notifyMembership(ownerId, createdId, "proposal");
  await recordDocumentCreated({
    ownerId,
    documentId: createdId,
    docKind,
    channel: "proposal",
    actorId: ownerId,
  });
  return { status: "created", docId: createdId };
}

/**
 * 内置报告自动入库（拍板 4）：仅当任务 kind 与 docKind 都在白名单内且用户
 * 未关闭 `autoFileReports` 时直接落正式文档；否则返回 skipped，由调用方
 * 回到原来的提案路径。
 */
export async function autoFinalizeReport(input: {
  ownerId: string;
  taskId: string;
  taskKind: TaskKind;
  source: "tool" | "deterministic";
  draft: NewDocDraft;
  /** 由调用方显式给出时优先；未给出则按任务回查发起会话（归属仍以 ownerId 收口）。 */
  sourceConversationId?: string | null;
}): Promise<FinalizeNewDocOutcome | { status: "skipped" }> {
  if (!isAutoFileableReport(input.taskKind, input.draft.docKind)) {
    return { status: "skipped" };
  }
  const prefs = await getAgentPrefs(input.ownerId);
  if (!prefs.autoFileReports) return { status: "skipped" };
  const sourceConversationId =
    input.sourceConversationId !== undefined
      ? input.sourceConversationId
      : ((
          await prisma.agentTask.findFirst({
            where: { id: input.taskId, ownerId: input.ownerId },
            select: { conversationId: true },
          })
        )?.conversationId ?? null);
  const outcome = await finalizeNewDoc({
    ownerId: input.ownerId,
    draft: input.draft,
    revisionNote: "AI 自动入库",
    sourceConversationId,
  });
  if (outcome.status === "created") {
    logEvent("agent.report.auto_filed", {
      taskId: input.taskId.slice(0, 8),
      kind: input.taskKind,
      docKind: input.draft.docKind,
      source: input.source,
      docId: outcome.docId,
    });
  }
  return outcome;
}
