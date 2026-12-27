import { isIndexDoc, isTopicDoc } from "@/lib/documents/taxonomy";

import type { LintIssue, LintIssueKind } from "./lint";
import { LINT_ISSUE_KINDS } from "./lint";

/**
 * 体检问题的生命周期口径（docs/00-总览与理念/对标WeKnora与screenpipe的第二大脑补全方向.md 批 3 A4）。
 *
 * 三件事都只在这里定义，IO 层（`issues.ts`）与页面不得各写一份：
 *   1. **分档**：一条问题归 L0（可自动修复的可逆元数据）/ L1（产提案逐条签收）/
 *      L2（只记录，不自动动）。分档按 kind + 文档分类判定——孤立只有主题页能自动
 *      归位，幽灵双链只有索引页能被自动重建（正文永不自动改）。
 *   2. **签名**：`kind:文档[:对端]`，重跑体检按它刷新而不是重复插入；
 *      原因文案会变（相似度、哈希），签名不能跟着变。
 *   3. **状态机**：open / ignored / resolved / superseded 的唯一迁移表；
 *      `ignored` 必须由人显式标记并记原因。
 *
 * 纯函数、零 IO：verify/wiki-issue-lifecycle.test.ts 直测。
 */

export type WikiIssueTier = "L0" | "L1" | "L2";

export type WikiIssueStatus = "open" | "ignored" | "resolved" | "superseded";

export const WIKI_ISSUE_STATUSES: readonly WikiIssueStatus[] = [
  "open",
  "ignored",
  "resolved",
  "superseded",
];

export const WIKI_ISSUE_STATUS_LABELS: Record<WikiIssueStatus, string> = {
  open: "待处理",
  ignored: "已忽略",
  resolved: "已处理",
  superseded: "已失效",
};

export const WIKI_ISSUE_TIER_LABELS: Record<WikiIssueTier, string> = {
  L0: "可直接修复",
  L1: "需签收提案",
  L2: "只记录",
};

/** 每个 kind 的默认档位；`classifyIssueTier` 会按文档分类再做两处收窄。 */
export const ISSUE_TIER_BY_KIND: Record<LintIssueKind, WikiIssueTier> = {
  orphan: "L0",
  semantic: "L2",
  dangling_source: "L1",
  ghost_link: "L1",
  empty_topic: "L2",
  duplicate_topic: "L1",
  missing_link: "L1",
  conflict_suspect: "L2",
  index_manual: "L2",
  page_schema: "L1",
  // 图片缺描述只提示：补描述会调用视觉模型（按张计费），必须人来点。
  images_missing_caption: "L2",
};

/**
 * 分档（唯一入口）。
 *
 *   - 孤立：主题页可归入**唯一匹配索引**（既有 `autoPlaceUnplacedTopics`，记
 *     `WikiIndexChange` 可撤销）→ L0；普通文档没有可撤销的元数据动作 → L2。
 *   - 幽灵双链：索引页是派生物，重建可清掉死链 → L0；普通文档要改正文 → L1。
 *   - 其余按 kind 表：语义/矛盾/空壳/索引人工编辑只记录，正文与页面结构走提案。
 */
export function classifyIssueTier(
  issue: Pick<LintIssue, "kind" | "docKind">,
): WikiIssueTier {
  if (issue.kind === "orphan") {
    return isTopicDoc({ docKind: issue.docKind }) ? "L0" : "L2";
  }
  if (issue.kind === "ghost_link") {
    return isIndexDoc({ docKind: issue.docKind }) ? "L0" : "L1";
  }
  return ISSUE_TIER_BY_KIND[issue.kind];
}

/** 状态的唯一迁移表：`ignored` 只能由人标记，系统同步不会把它改回 open。 */
export const ISSUE_STATUS_TRANSITIONS: Record<WikiIssueStatus, readonly WikiIssueStatus[]> = {
  open: ["ignored", "resolved", "superseded"],
  ignored: ["open", "resolved"],
  resolved: ["open"],
  superseded: ["open"],
};

export function canTransitionIssue(from: WikiIssueStatus, to: WikiIssueStatus): boolean {
  return ISSUE_STATUS_TRANSITIONS[from].includes(to);
}

export function isWikiIssueStatus(value: unknown): value is WikiIssueStatus {
  return typeof value === "string" && (WIKI_ISSUE_STATUSES as readonly string[]).includes(value);
}

export function isWikiIssueTier(value: unknown): value is WikiIssueTier {
  return value === "L0" || value === "L1" || value === "L2";
}

/** 忽略原因的长度上限（只存理由，不存正文）。 */
export const ISSUE_IGNORE_REASON_MAX = 200;

/**
 * 稳定签名：kind + 文档 + 对端（/ 缺失来源集合）。
 * 不含原因文案——相似度、哈希一变就换一条问题的做法会让生命周期失去意义。
 */
export function issueSignature(issue: Pick<LintIssue, "kind" | "docId" | "relatedDocId" | "missingDocIds">): string {
  const parts: string[] = [issue.kind, issue.docId];
  if (issue.relatedDocId) parts.push(issue.relatedDocId);
  if (issue.kind === "dangling_source" && issue.missingDocIds?.length) {
    parts.push([...issue.missingDocIds].sort().join(","));
  }
  return parts.join(":");
}

/**
 * 从签名里取回对端文档（`issueSignature` 的逆运算）。
 *
 * 只服务「重复主题页 → 直接打开合并预览」这一个入口：`WikiIssue` 行只存签名，
 * 不存对端列；签名格式是稳定契约（同文件生成），所以这里集中解析一次，
 * 页面不自己 `split(":")`（§7.2-14）。
 */
export interface ParsedIssueSignature {
  kind: LintIssueKind;
  docId: string;
  relatedDocId?: string;
}

export function parseIssueSignature(signature: string): ParsedIssueSignature | null {
  const parts = signature.split(":");
  if (parts.length < 2) return null;
  const kind = parts[0] as LintIssueKind;
  if (!LINT_ISSUE_KINDS.includes(kind)) return null;
  const docId = parts[1]?.trim();
  if (!docId) return null;
  // 只有「成对」类问题才有对端（重复主题页 / 缺双链 / 矛盾候选）。
  const relatedDocId = parts[2]?.trim() || undefined;
  return { kind, docId, ...(relatedDocId ? { relatedDocId } : {}) };
}

/** 体检结果 → 带分档与签名的待同步问题（按签名去重，原因取并集）。 */
export interface DetectedIssue {
  signature: string;
  kind: LintIssueKind;
  docId: string;
  title: string;
  tier: WikiIssueTier;
  reasons: string[];
}

const MAX_REASONS_PER_ISSUE = 20;

export function toDetectedIssues(issues: readonly LintIssue[]): DetectedIssue[] {
  const bySignature = new Map<string, DetectedIssue>();
  for (const issue of issues) {
    const signature = issueSignature(issue);
    const existing = bySignature.get(signature);
    if (!existing) {
      bySignature.set(signature, {
        signature,
        kind: issue.kind,
        docId: issue.docId,
        title: issue.title,
        tier: classifyIssueTier(issue),
        reasons: [...new Set(issue.reasons)].slice(0, MAX_REASONS_PER_ISSUE),
      });
      continue;
    }
    const merged = new Set([...existing.reasons, ...issue.reasons]);
    existing.reasons = [...merged].slice(0, MAX_REASONS_PER_ISSUE);
    existing.title = issue.title;
    existing.tier = classifyIssueTier(issue);
  }
  return [...bySignature.values()];
}

/** 同步所需的既有行投影（只读状态，不复制原因）。 */
export interface IssueSnapshot {
  signature: string;
  docId: string;
  status: WikiIssueStatus;
}

/** L0 执行结果：`fixed` 携带可撤销批次（自动归位）或说明（索引重建）。 */
export interface IssueFixResult {
  batchId?: string;
  note?: string;
}

export type IssueSyncOp =
  | { op: "create"; issue: DetectedIssue }
  | { op: "fixed"; issue: DetectedIssue; fix: IssueFixResult }
  | { op: "reopen"; issue: DetectedIssue }
  | { op: "refresh"; issue: DetectedIssue }
  | { op: "resolve"; signature: string }
  | { op: "supersede"; signature: string };

/**
 * 同步计划（纯函数）：体检结果 + 既有行 → 要执行的动作。
 *
 * 四条边界：
 *   - **只对本轮扫描到的文档判"消失"**：扫描有上限，没扫到的文档不能当成已修复；
 *   - 文档确实不存在（`missingDocIds`）→ superseded，比"已修复"诚实；
 *   - `ignored` 的人为决定优先：仍被检出就只刷新 lastSeenAt，不因再次检出而重置；
 *   - L0 修好的问题直接落 resolved（带 `fixBatchId`），不再作为待办留给用户。
 */
export function planIssueSync(input: {
  existing: readonly IssueSnapshot[];
  detected: readonly DetectedIssue[];
  /** 本轮体检实际扫描到的文档 id（扫描上限之外的不参与消失判定）。 */
  scannedDocIds: ReadonlySet<string>;
  /** 已确认不存在的文档 id（删除后问题置 superseded）。 */
  missingDocIds: ReadonlySet<string>;
  /** 本轮 L0 执行结果（签名 → 结果）。 */
  fixes: ReadonlyMap<string, IssueFixResult>;
}): IssueSyncOp[] {
  const existingBySignature = new Map(input.existing.map((row) => [row.signature, row]));
  const detectedSignatures = new Set<string>();
  const ops: IssueSyncOp[] = [];

  for (const issue of input.detected) {
    detectedSignatures.add(issue.signature);
    const row = existingBySignature.get(issue.signature);
    const fix = input.fixes.get(issue.signature);
    // 人明确忽略过的问题不再自动修（忽略是"别管它"的承诺）。
    if (fix && row?.status !== "ignored") {
      ops.push({ op: "fixed", issue, fix });
      continue;
    }
    if (!row) ops.push({ op: "create", issue });
    else if (row.status === "open" || row.status === "ignored") {
      ops.push({ op: "refresh", issue });
    } else {
      // resolved / superseded 又出现：重新打开，firstSeenAt 保留（这是同一件事）。
      ops.push({ op: "reopen", issue });
    }
  }

  for (const row of input.existing) {
    if (detectedSignatures.has(row.signature)) continue;
    if (row.status !== "open" && row.status !== "ignored") continue;
    if (input.missingDocIds.has(row.docId)) {
      ops.push({ op: "supersede", signature: row.signature });
      continue;
    }
    // 本轮没扫到：可能只是超出扫描上限 / 不在作用域，不能判已修复。
    if (!input.scannedDocIds.has(row.docId)) continue;
    if (row.status === "open") ops.push({ op: "resolve", signature: row.signature });
  }

  return ops;
}

/** 页面上"下一步怎么做"的固定说明（消费端不得另写一套话术）。 */
export const ISSUE_TIER_HINTS: Record<WikiIssueTier, string> = {
  L0: "可逆元数据（归位 / 索引重建）：开启「低风险自动生效」后由体检任务直接处理，可在索引结构里整批撤销。",
  L1: "需要改正文或页面结构：Agent 只产提案，你签收后才落库。",
  L2: "只记录，不自动动：留给你判断，或等语义 / 矛盾判断有更确定的依据。",
};
