import { buildSearchText } from "@/lib/search/tokenize";
import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import {
  applyAdoptedTags,
} from "@/lib/documents/tags-write";
import {
  mergeAdoptedTags,
  parseTags,
  reconcileManualTagEdit,
} from "@/lib/documents/tags";
import { notifyMembership } from "./compile-signal";
import { mergeTags } from "./proposals";

/**
 * 低风险元数据写路径（提案简化方案 §3，L0）：标签 / 移动目录。
 *
 * 两个调用方共用同一套落库规则：
 *   - `acceptProposal`（人工签收提案）：事务内抢占提案 + 写元数据；
 *   - 整理任务的工具（L0 自动生效，`prefs.autoApplyLowRisk` 默认开）：
 *     直接落库，不产提案；标签只走 `mergeAdoptedTags`（只增、跳过拒绝名单、
 *     不动 `updatedAt`），移动直接换 `folderId`。
 *
 * 红线：这里永远不碰正文（content / blocks），正文变更仍只能走提案签收。
 */

/** 目标文档按 edit 角色可见（owner 永远顶格）；不存在 = 提案/调用失效。 */
export async function loadEditableDoc(ownerId: string, docId: string | null) {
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
      // 自动并入名册：签收后关系层双写要沿用它（R2）。
      autoSourceDocIds: true,
      ownerId: true,
      updatedAt: true,
    },
  });
}

export type EditableDoc = NonNullable<Awaited<ReturnType<typeof loadEditableDoc>>>;

export type TagChangeResult =
  | { status: "applied"; docId: string; added: string[] }
  | { status: "no_change"; docId: string }
  | { status: "doc_missing" }
  | { status: "conflict" };

/**
 * 标签落库。
 *   - mode="accept"：人工签收，可带 remove（维护拒绝名单），事务内抢占 proposalId；
 *   - mode="auto"：L0 自动生效，**只增不删**（忽略 remove），CAS 重试 2 次，
 *     连续落空返回 conflict（调用方降级成提案，不覆盖用户并发改动）。
 */
export async function applyTagChange(input: {
  ownerId: string;
  docId: string;
  add: readonly string[];
  remove?: readonly string[];
  mode: "auto" | "accept";
  /** accept 模式必填：与文档写入同事务抢占提案。 */
  proposalId?: string;
}): Promise<TagChangeResult> {
  if (input.mode === "auto") {
    let doc = await loadEditableDoc(input.ownerId, input.docId);
    if (!doc) return { status: "doc_missing" };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { tags, added } = mergeAdoptedTags(
        parseTags(doc.tags),
        input.add,
        parseTags(doc.tagRejected),
      );
      if (added.length === 0) return { status: "no_change", docId: doc.id };
      const ok = await applyAdoptedTags({
        docId: doc.id,
        tags,
        searchText: buildSearchText({
          title: doc.title,
          content: doc.content,
          summary: doc.summary,
          tags,
        }),
        expectedTags: doc.tags,
      });
      if (ok) {
        notifyMembership(input.ownerId, doc.id, "tags");
        return { status: "applied", docId: doc.id, added };
      }
      const next = await loadEditableDoc(input.ownerId, input.docId);
      if (!next) return { status: "doc_missing" };
      doc = next;
    }
    return { status: "conflict" };
  }

  if (!input.proposalId) throw new Error("applyTagChange accept 模式必须带 proposalId");
  const doc = await loadEditableDoc(input.ownerId, input.docId);
  if (!doc) return { status: "doc_missing" };
  const currentTags = parseTags(doc.tags);
  const { tags, rejected } = reconcileManualTagEdit({
    current: currentTags,
    next: mergeTags(currentTags, input.add, input.remove ?? []),
    aiTags: parseTags(doc.aiTags),
    rejected: parseTags(doc.tagRejected),
  });
  const added = tags.filter((tag) => !currentTags.includes(tag));
  const proposalId = input.proposalId;
  const outcome = await prisma.$transaction(async (tx) => {
    const claimed = await tx.agentProposal.updateMany({
      where: { id: proposalId, status: "pending" },
      data: { status: "accepted", reviewedAt: new Date() },
    });
    if (claimed.count === 0) return "conflict" as const;
    const ok = await applyAdoptedTags({
      docId: doc.id,
      tags,
      tagRejected: rejected,
      searchText: buildSearchText({
        title: doc.title,
        content: doc.content,
        summary: doc.summary,
        tags,
      }),
      tx,
    });
    if (!ok) throw new Error("目标文档已不存在");
    await tx.agentProposal.update({
      where: { id: proposalId },
      data: { appliedDocId: doc.id },
    });
    return "applied" as const;
  });
  if (outcome === "conflict") return { status: "conflict" };
  notifyMembership(input.ownerId, doc.id, "tags");
  return { status: "applied", docId: doc.id, added };
}

export type MoveChangeResult =
  | { status: "applied"; docId: string }
  | { status: "doc_missing" }
  | { status: "folder_missing" }
  | { status: "conflict" };

/** 移动目录落库：accept 走事务抢占，auto 直接换 folderId（可逆元数据）。 */
export async function applyMove(input: {
  ownerId: string;
  docId: string;
  folderId: string | null;
  proposalId?: string;
}): Promise<MoveChangeResult> {
  const doc = await loadEditableDoc(input.ownerId, input.docId);
  if (!doc) return { status: "doc_missing" };
  if (input.folderId) {
    const folder = await prisma.folder.findFirst({
      where: { id: input.folderId, ownerId: input.ownerId },
      select: { id: true },
    });
    if (!folder) return { status: "folder_missing" };
  }
  if (!input.proposalId) {
    await prisma.document.update({
      where: { id: doc.id },
      data: { folderId: input.folderId },
    });
    return { status: "applied", docId: doc.id };
  }
  const proposalId = input.proposalId;
  const claimed = await prisma.$transaction(async (tx) => {
    const claim = await tx.agentProposal.updateMany({
      where: { id: proposalId, status: "pending" },
      data: { status: "accepted", reviewedAt: new Date() },
    });
    if (claim.count === 0) return false;
    await tx.document.update({
      where: { id: doc.id },
      data: { folderId: input.folderId },
    });
    await tx.agentProposal.update({
      where: { id: proposalId },
      data: { appliedDocId: doc.id },
    });
    return true;
  });
  if (!claimed) return { status: "conflict" };
  return { status: "applied", docId: doc.id };
}
