import { prisma } from "@/lib/db";
import { parseStringArray } from "@/lib/db-mappers";
import { logEvent } from "@/lib/observability";

import {
  ISSUE_IGNORE_REASON_MAX,
  canTransitionIssue,
  isWikiIssueStatus,
  isWikiIssueTier,
  planIssueSync,
  type DetectedIssue,
  type IssueFixResult,
  type WikiIssueStatus,
  type WikiIssueTier,
} from "./issues-pure";

/**
 * 体检问题生命周期的 IO 层（批 3 A4）。
 *
 * 两条硬规矩：
 *   1. **状态只在这里改**：路由 / 页面 / 任务都调用 `setWikiIssueStatus` 或
 *      `syncWikiIssues`，不得直接 `prisma.wikiIssue.update({ status })`；
 *   2. **只记结构与原因**：`reasons` / `ignoredReason` 不复制正文（与 §5.9 同源）。
 *
 * 同步（`syncWikiIssues`）由 lint_audit 的预计算调用：L0 修复先跑，再按
 * `planIssueSync` 的计划落库——扫到的消失才算 resolved，文档删除才 superseded。
 */

export const WIKI_ISSUE_LIST_LIMIT = 100;

export interface SyncWikiIssuesInput {
  ownerId: string;
  taskId?: string | null;
  detected: readonly DetectedIssue[];
  /** 本轮体检实际扫描到的文档 id（扫描上限之外的不参与消失判定）。 */
  scannedDocIds: ReadonlySet<string>;
  /** L0 执行结果（签名 → 批次 / 说明）。 */
  fixes?: ReadonlyMap<string, IssueFixResult>;
}

export interface SyncWikiIssuesResult {
  created: number;
  fixed: number;
  reopened: number;
  refreshed: number;
  resolved: number;
  superseded: number;
}

function reasonsJson(reasons: readonly string[]): string {
  return JSON.stringify([...new Set(reasons)].slice(0, 20));
}

async function missingDocumentIds(
  rows: readonly { docId: string; status: string }[],
  scannedDocIds: ReadonlySet<string>,
): Promise<Set<string>> {
  const candidates = [
    ...new Set(
      rows
        .filter((row) => row.status === "open" || row.status === "ignored")
        .map((row) => row.docId)
        .filter((docId) => !scannedDocIds.has(docId)),
    ),
  ];
  if (candidates.length === 0) return new Set();
  const found = await prisma.document.findMany({
    where: { id: { in: candidates } },
    select: { id: true },
  });
  const foundIds = new Set(found.map((row) => row.id));
  return new Set(candidates.filter((docId) => !foundIds.has(docId)));
}

/**
 * 体检结果 → 问题表（幂等，重跑只刷新不重复插入）。
 * 任何失败都不抛：体检报告已经生成，问题生命周期是附带产物。
 */
export async function syncWikiIssues(input: SyncWikiIssuesInput): Promise<SyncWikiIssuesResult> {
  const emptyResult: SyncWikiIssuesResult = {
    created: 0,
    fixed: 0,
    reopened: 0,
    refreshed: 0,
    resolved: 0,
    superseded: 0,
  };
  try {
    const rows = await prisma.wikiIssue.findMany({
      where: { ownerId: input.ownerId },
      select: { signature: true, docId: true, status: true },
    });
    const missingDocIds = await missingDocumentIds(rows, input.scannedDocIds);
    const ops = planIssueSync({
      existing: rows.flatMap((row) =>
        isWikiIssueStatus(row.status)
          ? [{ signature: row.signature, docId: row.docId, status: row.status }]
          : [],
      ),
      detected: input.detected,
      scannedDocIds: input.scannedDocIds,
      missingDocIds,
      fixes: input.fixes ?? new Map(),
    });

    const now = new Date();
    const result: SyncWikiIssuesResult = { ...emptyResult };

    for (const op of ops) {
      if (op.op === "create" || op.op === "fixed") {
        const fixed = op.op === "fixed";
        const issue = op.issue;
        const data = {
          title: issue.title,
          tier: issue.tier,
          reasons: reasonsJson(issue.reasons),
          lastSeenAt: now,
          lastTaskId: input.taskId ?? null,
          ...(fixed
            ? {
                status: "resolved" as const,
                resolvedAt: now,
                fixBatchId: op.fix.batchId ?? null,
              }
            : {}),
        };
        await prisma.wikiIssue.upsert({
          where: {
            ownerId_signature: { ownerId: input.ownerId, signature: issue.signature },
          },
          create: {
            ownerId: input.ownerId,
            kind: issue.kind,
            signature: issue.signature,
            documentId: issue.docId,
            ...data,
            ...(fixed ? {} : { status: "open" as const }),
          },
          update: data,
        });
        if (fixed) result.fixed += 1;
        else result.created += 1;
        continue;
      }

      if (op.op === "refresh") {
        await prisma.wikiIssue.updateMany({
          where: { ownerId: input.ownerId, signature: op.issue.signature },
          data: {
            title: op.issue.title,
            tier: op.issue.tier,
            reasons: reasonsJson(op.issue.reasons),
            lastSeenAt: now,
            lastTaskId: input.taskId ?? null,
          },
        });
        result.refreshed += 1;
        continue;
      }

      if (op.op === "reopen") {
        await prisma.wikiIssue.updateMany({
          where: { ownerId: input.ownerId, signature: op.issue.signature },
          data: {
            title: op.issue.title,
            tier: op.issue.tier,
            reasons: reasonsJson(op.issue.reasons),
            status: "open",
            resolvedAt: null,
            ignoredAt: null,
            ignoredReason: null,
            lastSeenAt: now,
            lastTaskId: input.taskId ?? null,
          },
        });
        result.reopened += 1;
        continue;
      }

      if (op.op === "resolve") {
        const updated = await prisma.wikiIssue.updateMany({
          where: { ownerId: input.ownerId, signature: op.signature, status: "open" },
          data: { status: "resolved", resolvedAt: now },
        });
        result.resolved += updated.count;
        continue;
      }

      const updated = await prisma.wikiIssue.updateMany({
        where: {
          ownerId: input.ownerId,
          signature: op.signature,
          status: { in: ["open", "ignored"] },
        },
        data: { status: "superseded", resolvedAt: now },
      });
      result.superseded += updated.count;
    }

    logEvent("wiki.issue.sync", {
      owner: input.ownerId.slice(0, 8),
      docs: input.scannedDocIds.size,
      detected: input.detected.length,
      ...result,
    });
    return result;
  } catch (error) {
    logEvent("wiki.issue.sync", {
      owner: input.ownerId.slice(0, 8),
      outcome: "error",
      reason: error instanceof Error ? error.message.slice(0, 120) : "unknown",
    });
    return emptyResult;
  }
}

/* ------------------------------ 状态变更 ------------------------------ */

export type SetWikiIssueStatusResult =
  | { ok: true; status: WikiIssueStatus }
  | {
      ok: false;
      reason:
        | "not_found"
        | "invalid_status"
        | "invalid_transition"
        | "reason_required"
        | "reason_too_long";
      message: string;
    };

/**
 * 人显式改状态（忽略 / 已处理 / 重新打开）的唯一入口。
 * `ignored` 必须给原因——"我看过，不修"本身就是要留下来的判断，
 * 否则下一次体检还会被当成新问题。
 */
export async function setWikiIssueStatus(input: {
  ownerId: string;
  id: string;
  status: WikiIssueStatus;
  reason?: string;
  actorId?: string | null;
}): Promise<SetWikiIssueStatusResult> {
  if (!isWikiIssueStatus(input.status)) {
    return { ok: false, reason: "invalid_status", message: "未知的问题状态" };
  }
  const row = await prisma.wikiIssue.findFirst({
    where: { id: input.id, ownerId: input.ownerId },
    select: { status: true, tier: true, kind: true },
  });
  if (!row) {
    return { ok: false, reason: "not_found", message: "这条体检问题已不存在，请刷新" };
  }
  if (!isWikiIssueStatus(row.status)) {
    return { ok: false, reason: "invalid_status", message: "这条问题的状态异常，请刷新" };
  }
  if (!canTransitionIssue(row.status, input.status)) {
    return {
      ok: false,
      reason: "invalid_transition",
      message: `不能从「${row.status}」直接改为「${input.status}」`,
    };
  }

  const reason = (input.reason ?? "").trim();
  if (input.status === "ignored") {
    if (!reason) {
      return { ok: false, reason: "reason_required", message: "忽略需要写一句原因" };
    }
    if (reason.length > ISSUE_IGNORE_REASON_MAX) {
      return {
        ok: false,
        reason: "reason_too_long",
        message: `忽略原因最多 ${ISSUE_IGNORE_REASON_MAX} 字`,
      };
    }
  }

  const now = new Date();
  await prisma.wikiIssue.update({
    where: { id: input.id },
    data: {
      status: input.status,
      ignoredReason: input.status === "ignored" ? reason : null,
      ignoredAt: input.status === "ignored" ? now : null,
      resolvedAt: input.status === "resolved" ? now : null,
    },
  });

  // 只记状态与档位，不记原因文本（可能是用户内容）。
  logEvent("wiki.issue.status", {
    kind: row.kind,
    tier: isWikiIssueTier(row.tier) ? row.tier : "L2",
    from: row.status,
    to: input.status,
    hasReason: reason.length > 0,
  });
  return { ok: true, status: input.status };
}

/* ------------------------------ 读模型 ------------------------------ */

export interface WikiIssueRow {
  id: string;
  kind: string;
  signature: string;
  docId: string;
  title: string;
  tier: WikiIssueTier;
  status: WikiIssueStatus;
  reasons: string[];
  ignoredReason: string | null;
  fixBatchId: string | null;
  lastTaskId: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
  resolvedAt: number | null;
}

export interface WikiIssueBundle {
  items: WikiIssueRow[];
  /** 超过本页上限（items 只含前 WIKI_ISSUE_LIST_LIMIT 条）。 */
  truncated: boolean;
  counts: Record<WikiIssueStatus, number>;
}

const EMPTY_COUNTS: Record<WikiIssueStatus, number> = {
  open: 0,
  ignored: 0,
  resolved: 0,
  superseded: 0,
};

/** 页面读模型：按状态筛，默认只看待处理。 */
export async function loadWikiIssues(
  ownerId: string,
  options?: { status?: WikiIssueStatus; tier?: WikiIssueTier; limit?: number },
): Promise<WikiIssueBundle> {
  const status = options?.status ?? "open";
  const limit = Math.min(Math.max(options?.limit ?? WIKI_ISSUE_LIST_LIMIT, 1), 300);

  const [groups, rows] = await Promise.all([
    prisma.wikiIssue.groupBy({
      by: ["status"],
      where: { ownerId },
      _count: { _all: true },
    }),
    prisma.wikiIssue.findMany({
      where: {
        ownerId,
        status,
        ...(options?.tier ? { tier: options.tier } : {}),
      },
      orderBy: [{ tier: "asc" }, { lastSeenAt: "desc" }],
      take: limit + 1,
      select: {
        id: true,
        kind: true,
        signature: true,
        documentId: true,
        title: true,
        tier: true,
        status: true,
        reasons: true,
        ignoredReason: true,
        fixBatchId: true,
        lastTaskId: true,
        firstSeenAt: true,
        lastSeenAt: true,
        resolvedAt: true,
      },
    }),
  ]);

  const counts = { ...EMPTY_COUNTS };
  for (const group of groups) {
    if (isWikiIssueStatus(group.status)) counts[group.status] = group._count._all;
  }

  return {
    items: rows.slice(0, limit).flatMap((row) =>
      isWikiIssueStatus(row.status) && isWikiIssueTier(row.tier)
        ? [
            {
              id: row.id,
              kind: row.kind,
              signature: row.signature,
              docId: row.documentId,
              title: row.title,
              tier: row.tier,
              status: row.status,
              reasons: parseStringArray(row.reasons),
              ignoredReason: row.ignoredReason,
              fixBatchId: row.fixBatchId,
              lastTaskId: row.lastTaskId,
              firstSeenAt: row.firstSeenAt.getTime(),
              lastSeenAt: row.lastSeenAt.getTime(),
              resolvedAt: row.resolvedAt ? row.resolvedAt.getTime() : null,
            },
          ]
        : [],
    ),
    truncated: rows.length > limit,
    counts,
  };
}
