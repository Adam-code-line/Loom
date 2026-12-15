/**
 * 知识回流更新流的写入侧（docs/00-总览与理念/第二大脑能力补全方案.md F1）。
 *
 * 三条硬规矩：
 *   1. **永不阻塞主写入**：记录失败只打事件（`wiki.update.record_failed`），
 *      由调用方在各自写路径成功后 fire-and-forget 地 await，不影响文档落库；
 *   2. **只记结构不记正文**：detail 只放小节名 / 来源 id / 渠道 / via；
 *   3. **同页窗口聚合**：同一文档同类更新 30 分钟内合并成一条（取最新 + 要点并集），
 *      避免连续自动保存把更新流刷成一条长龙。
 *
 * 90 天滚动清理在每次写入时顺手执行（写时清理，不另起定时任务）。
 * 索引结构类更新（WikiIndexChange）不在这里重复写：读模型统一归并映射。
 */

import { prisma } from "@/lib/db";
import { isBriefDoc, isIndexDoc, isTopicDoc } from "@/lib/documents/taxonomy";
import { logEvent } from "@/lib/observability";
import {
  WIKI_UPDATE_KIND_LEVEL,
  buildTopicUpdateDetail,
  mergeWikiUpdateDetail,
  parseWikiUpdateDetail,
  type TopicUpdateSnapshot,
  type WikiDocChannel,
  type WikiUpdateDetail,
  type WikiUpdateKind,
  type WikiUpdateLevel,
  type WikiUpdateVia,
} from "@/lib/wiki/updates-pure";

export const WIKI_UPDATE_RETENTION_DAYS = 90;
export const WIKI_UPDATE_COALESCE_MS = 30 * 60 * 1000;
/** 新索引建完后自动生成导语：窗口内不重复记一条「索引更新」。 */
export const WIKI_UPDATE_INTRO_SKIP_MS = 10 * 60 * 1000;

/** 连续变更聚合的更新类型（同 owner + 同文档 + 同类型，窗口内合并）。 */
export const WIKI_UPDATE_COALESCE_KINDS: ReadonlySet<WikiUpdateKind> = new Set([
  "index_edited",
  "topic_compiled",
  "topic_edited",
  "topic_sources_changed",
  "doc_edited",
]);

function failReason(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 200) : String(error);
}

export interface RecordWikiUpdateInput {
  ownerId: string;
  level: WikiUpdateLevel;
  kind: WikiUpdateKind;
  documentId: string;
  detail?: WikiUpdateDetail;
  actorId?: string | null;
}

/**
 * 写入一条更新日志（含同页聚合与滚动清理）。
 * 失败只打事件不抛错。
 */
export async function recordWikiUpdate(input: RecordWikiUpdateInput): Promise<void> {
  if (WIKI_UPDATE_KIND_LEVEL[input.kind] !== input.level) {
    logEvent("wiki.update.record_failed", {
      level: input.level,
      kind: input.kind,
      reason: "level_mismatch",
    });
    return;
  }
  const detail = input.detail ?? {};
  try {
    const now = new Date();
    let coalesced = false;
    if (WIKI_UPDATE_COALESCE_KINDS.has(input.kind)) {
      const recent = await prisma.wikiUpdate.findFirst({
        where: {
          ownerId: input.ownerId,
          documentId: input.documentId,
          kind: input.kind,
          createdAt: { gte: new Date(now.getTime() - WIKI_UPDATE_COALESCE_MS) },
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, detail: true },
      });
      if (recent) {
        const merged = mergeWikiUpdateDetail(parseWikiUpdateDetail(recent.detail), detail);
        await prisma.wikiUpdate.update({
          where: { id: recent.id },
          data: {
            detail: JSON.stringify(merged),
            createdAt: now,
            actorId: input.actorId ?? null,
          },
        });
        coalesced = true;
      }
    }
    if (!coalesced) {
      await prisma.wikiUpdate.create({
        data: {
          ownerId: input.ownerId,
          level: input.level,
          kind: input.kind,
          documentId: input.documentId,
          detail: JSON.stringify(detail),
          actorId: input.actorId ?? null,
          createdAt: now,
        },
      });
    }
    logEvent("wiki.update.record", {
      level: input.level,
      kind: input.kind,
      coalesced: coalesced ? 1 : 0,
    });
    // 90 天滚动清理（写时清理）：失败只留痕，不影响本次记录。
    await prisma.wikiUpdate
      .deleteMany({
        where: {
          ownerId: input.ownerId,
          createdAt: { lt: new Date(now.getTime() - WIKI_UPDATE_RETENTION_DAYS * 24 * 60 * 60 * 1000) },
        },
      })
      .catch((error: unknown) => {
        logEvent("wiki.update.prune_failed", { reason: failReason(error) });
      });
  } catch (error) {
    logEvent("wiki.update.record_failed", {
      level: input.level,
      kind: input.kind,
      reason: failReason(error),
    });
  }
}

export interface DocumentCreatedInput {
  ownerId: string;
  documentId: string;
  docKind: string | null;
  channel: WikiDocChannel;
  actorId?: string | null;
}

/**
 * 新文档落库后的更新记录：主题页 → `topic_created`；普通文档 → `doc_added`（带渠道）。
 * 索引页的创建由 `WikiIndexChange` 审计覆盖、简报是派生内容，两者都跳过。
 */
export async function recordDocumentCreated(input: DocumentCreatedInput): Promise<void> {
  if (isIndexDoc({ docKind: input.docKind }) || isBriefDoc({ docKind: input.docKind })) return;
  if (isTopicDoc({ docKind: input.docKind })) {
    await recordWikiUpdate({
      ownerId: input.ownerId,
      level: "topic",
      kind: "topic_created",
      documentId: input.documentId,
      detail: {
        channel: input.channel,
        via: input.channel === "proposal" ? "proposal" : "manual",
      },
      actorId: input.actorId ?? null,
    });
    return;
  }
  await recordWikiUpdate({
    ownerId: input.ownerId,
    level: "doc",
    kind: "doc_added",
    documentId: input.documentId,
    detail: { channel: input.channel },
    actorId: input.actorId ?? null,
  });
}

export interface ContentUpdateInput {
  ownerId: string;
  documentId: string;
  docKind: string | null;
  inbox: boolean;
  before: TopicUpdateSnapshot;
  after: TopicUpdateSnapshot;
  via: WikiUpdateVia;
  /** 提案签收时的类型：edit_doc 改主题页记「编译更新」，其余记「编辑主题页」。 */
  proposalKind?: "edit_doc" | "link_suggestions";
  actorId?: string | null;
}

async function hasRecentIndexCreation(ownerId: string, documentId: string): Promise<boolean> {
  const recent = await prisma.wikiIndexChange.findFirst({
    where: {
      ownerId,
      documentId,
      action: "create-index",
      createdAt: { gte: new Date(Date.now() - WIKI_UPDATE_INTRO_SKIP_MS) },
    },
    select: { id: true },
  });
  return Boolean(recent);
}

/**
 * 文档正文 / 标题 / 来源变更后的更新记录（统一入口，写路径不各写一套判定）。
 *
 *   - 草稿（inbox）不记：草稿还没进知识库，转正由 `recordDocumentCreated` 记；
 *   - 主题页：小节级 diff（含改名与来源）为空则不记；`proposalKind === "edit_doc"`
 *     记 `topic_compiled`，其余记 `topic_edited`；
 *   - 索引页：记 `index_edited`；导语自动生成若紧跟在新建索引后则跳过；
 *   - 普通文档：只在正文变化时记 `doc_edited`（聚合窗口内合并）。
 */
export async function recordContentUpdate(input: ContentUpdateInput): Promise<void> {
  if (input.inbox) return;
  if (isBriefDoc({ docKind: input.docKind })) return;
  try {
    if (isIndexDoc({ docKind: input.docKind })) {
      if (input.via === "intro" && (await hasRecentIndexCreation(input.ownerId, input.documentId))) {
        return;
      }
      const renamed = input.before.title.trim() !== input.after.title.trim();
      const contentChanged = input.before.content !== input.after.content;
      if (!renamed && !contentChanged) return;
      await recordWikiUpdate({
        ownerId: input.ownerId,
        level: "index",
        kind: "index_edited",
        documentId: input.documentId,
        detail: { via: input.via, renamed, contentChanged },
        actorId: input.actorId ?? null,
      });
      return;
    }
    if (isTopicDoc({ docKind: input.docKind })) {
      const detail = buildTopicUpdateDetail({
        before: input.before,
        after: input.after,
        via: input.via,
      });
      if (!detail) return;
      const kind: WikiUpdateKind =
        input.proposalKind === "edit_doc" ? "topic_compiled" : "topic_edited";
      await recordWikiUpdate({
        ownerId: input.ownerId,
        level: "topic",
        kind,
        documentId: input.documentId,
        detail,
        actorId: input.actorId ?? null,
      });
      return;
    }
    if (input.before.content === input.after.content) return;
    await recordWikiUpdate({
      ownerId: input.ownerId,
      level: "doc",
      kind: "doc_edited",
      documentId: input.documentId,
      detail: {
        via: input.via,
        renamed: input.before.title.trim() !== input.after.title.trim(),
      },
      actorId: input.actorId ?? null,
    });
  } catch (error) {
    logEvent("wiki.update.record_failed", {
      docKind: input.docKind ?? "",
      via: input.via,
      reason: failReason(error),
    });
  }
}
