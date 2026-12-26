import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";
import { getAgentPrefs } from "@/lib/preferences/server";

import { ensureIndexPage } from "./ensure-index";
import { autoPlaceUnplacedTopics } from "./index-navigation";
import type { DetectedIssue, IssueFixResult } from "./issues-pure";

/**
 * L0 低风险自动修复（批 3 A4，拍板 §九-3：**只碰可逆元数据**）。
 *
 * 两类动作，都是既有确定性路径的复用，不新造写路径：
 *   1. **孤立归位**：主题页按 `planWikiAutoPlacement` 归入唯一匹配索引
 *      （`autoPlaceUnplacedTopics`，审计写 `WikiIndexChange`，可按 batchId 整批撤销）；
 *   2. **索引页重建**：索引页上的幽灵双链由 `ensureIndexPage` 重新生成清掉；
 *      「人改即冻结」照旧生效，冻结 / 没变化（`unchanged`）都不算修好。
 *
 * 三条红线：
 *   - 偏好 `autoApplyLowRisk` 关闭 → 一律不动，问题照常留给提案 / 只记录；
 *   - **人忽略过的问题不再自动修**（忽略 = 别管它）；
 *   - 永不改正文：普通文档的幽灵双链、缺互链、重复主题都走 L1 提案。
 *
 * 消费端（precompute）只读返回的 `fixes`，不在这里改问题状态——状态迁移统一由
 * `issues.ts` 的同步入口落库，避免两处各写一套状态。
 */

export interface LowRiskFixOutcome {
  fixes: Map<string, IssueFixResult>;
  attempted: number;
  fixed: number;
  skipped: number;
  disabled: boolean;
}

export async function applyLowRiskIssueFixes(input: {
  ownerId: string;
  issues: readonly DetectedIssue[];
}): Promise<LowRiskFixOutcome> {
  const l0 = input.issues.filter((issue) => issue.tier === "L0");
  if (l0.length === 0) {
    return { fixes: new Map(), attempted: 0, fixed: 0, skipped: 0, disabled: false };
  }

  const prefs = await getAgentPrefs(input.ownerId);
  if (!prefs.autoApplyLowRisk) {
    logEvent("wiki.issue.auto_fix", {
      owner: input.ownerId.slice(0, 8),
      attempted: l0.length,
      fixed: 0,
      skipped: l0.length,
      disabled: 1,
    });
    return { fixes: new Map(), attempted: l0.length, fixed: 0, skipped: l0.length, disabled: true };
  }

  // 人忽略过的问题不再自动修（忽略是"别管它"的承诺）。
  const ignored = await prisma.wikiIssue.findMany({
    where: { ownerId: input.ownerId, status: "ignored" },
    select: { signature: true },
  });
  const ignoredSignatures = new Set(ignored.map((row) => row.signature));

  const fixes = new Map<string, IssueFixResult>();
  const skipped: string[] = [];
  const candidates = l0.filter((issue) => !ignoredSignatures.has(issue.signature));

  // 1) 孤立主题：按文档逐个归位（同一批归位共用 batchId，可整批撤销）。
  const orphansByDoc = new Map<string, DetectedIssue[]>();
  for (const issue of candidates) {
    if (issue.kind !== "orphan") continue;
    const list = orphansByDoc.get(issue.docId) ?? [];
    list.push(issue);
    orphansByDoc.set(issue.docId, list);
  }
  for (const [docId, issues] of orphansByDoc) {
    const outcome = await autoPlaceUnplacedTopics({
      ownerId: input.ownerId,
      documentIds: [docId],
    });
    if (outcome.placed > 0 && outcome.batchId) {
      for (const issue of issues) fixes.set(issue.signature, { batchId: outcome.batchId });
    } else {
      skipped.push(...issues.map((issue) => issue.signature));
    }
  }

  // 2) 索引页重建：一次重建覆盖该 owner 的全部索引页幽灵双链。
  const indexGhosts = candidates.filter((issue) => issue.kind === "ghost_link");
  if (indexGhosts.length > 0) {
    const rebuilt = await ensureIndexPage(input.ownerId);
    if (rebuilt.outcome === "created" || rebuilt.outcome === "updated") {
      for (const issue of indexGhosts) {
        fixes.set(issue.signature, { note: `index_${rebuilt.outcome}` });
      }
    } else {
      // unchanged（正文没变，死链还在）/ frozen（人改过）/ empty / error：都不算修好。
      skipped.push(...indexGhosts.map((issue) => issue.signature));
    }
  }

  for (const issue of candidates) {
    if (fixes.has(issue.signature)) continue;
    if (!skipped.includes(issue.signature)) skipped.push(issue.signature);
  }

  logEvent("wiki.issue.auto_fix", {
    owner: input.ownerId.slice(0, 8),
    attempted: l0.length,
    fixed: fixes.size,
    skipped: skipped.length + l0.length - candidates.length,
    disabled: 0,
  });

  return {
    fixes,
    attempted: l0.length,
    fixed: fixes.size,
    skipped: skipped.length + (l0.length - candidates.length),
    disabled: false,
  };
}
