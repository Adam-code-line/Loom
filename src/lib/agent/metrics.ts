import {
  KIND_LABELS,
  REJECT_REASON_LABELS,
  TASK_SOURCE_LABELS,
  isRejectReason,
  isTaskKind,
  isTaskSource,
  type RejectReason,
  type TaskKind,
  type TaskSource,
} from "./types";

/**
 * 来源度量（docs/05-对话与Agent/对话与Agent边界收敛方案.md B4）。
 *
 * 回答一个问题：**哪个入口派的任务最容易被签收。**
 * 只做纯聚合，不碰 prisma；页面负责把近 30 天的任务 / 提案行喂进来。
 *
 * 口径：
 *   - tasks / proposals：按任务来源归组，source 白名单外一律 unknown；
 *   - acceptedRate = 已签收 /（已签收 + 已拒绝），不含待签收——
 *     否则"任务刚派发还没人看"会被误读成质量差；
 *   - 没有已决样本时返回 null，页面显示 "—"。
 */

export interface SourceStatTask {
  source: string;
}

export interface SourceStatProposal {
  source: string;
  status: string;
}

export interface SourceStat {
  source: TaskSource;
  label: string;
  tasks: number;
  proposals: number;
  pending: number;
  accepted: number;
  rejected: number;
  acceptedRate: number | null;
}

export interface ProposalStatusCount {
  status: string;
  count: number;
}

function countOf(rows: readonly ProposalStatusCount[], status: string): number {
  return rows.find((row) => row.status === status)?.count ?? 0;
}

/**
 * 签收率 = accepted / (accepted + rejected)。
 *
 * 不含 pending（还没人看），也不含 stale / superseded（系统自动失效），
 * 否则自动过期会拉低「质量」。任务台与来源度量必须共用这一条公式。
 */
export function acceptanceRate(rows: readonly ProposalStatusCount[]): number | null {
  const accepted = countOf(rows, "accepted");
  const rejected = countOf(rows, "rejected");
  const decided = accepted + rejected;
  return decided > 0 ? Math.round((accepted / decided) * 100) : null;
}

/**
 * 失效率 = stale / (accepted + rejected + stale)。
 *
 * 单独表达「因目标变更没来得及签收」，不混进签收率分母；
 * superseded 是被新提案取代，不算失效。
 */
export function expiredRate(rows: readonly ProposalStatusCount[]): number | null {
  const accepted = countOf(rows, "accepted");
  const rejected = countOf(rows, "rejected");
  const stale = countOf(rows, "stale");
  const base = accepted + rejected + stale;
  return base > 0 ? Math.round((stale / base) * 100) : null;
}

export function summarizeSourceStats(
  tasks: readonly SourceStatTask[],
  proposals: readonly SourceStatProposal[],
): SourceStat[] {
  const buckets = new Map<TaskSource, Omit<SourceStat, "label" | "acceptedRate">>();

  const bucketOf = (raw: string) => {
    const source = isTaskSource(raw) ? raw : "unknown";
    let bucket = buckets.get(source);
    if (!bucket) {
      bucket = {
        source,
        tasks: 0,
        proposals: 0,
        pending: 0,
        accepted: 0,
        rejected: 0,
      };
      buckets.set(source, bucket);
    }
    return bucket;
  };

  for (const task of tasks) bucketOf(task.source).tasks += 1;
  for (const proposal of proposals) {
    const bucket = bucketOf(proposal.source);
    bucket.proposals += 1;
    if (proposal.status === "pending") bucket.pending += 1;
    else if (proposal.status === "accepted") bucket.accepted += 1;
    else if (proposal.status === "rejected") bucket.rejected += 1;
  }

  return [...buckets.values()]
    .map((bucket) => {
      return {
        ...bucket,
        label: TASK_SOURCE_LABELS[bucket.source],
        acceptedRate: acceptanceRate([
          { status: "accepted", count: bucket.accepted },
          { status: "rejected", count: bucket.rejected },
        ]),
      };
    })
    .sort((a, b) => b.tasks - a.tasks || a.label.localeCompare(b.label, "zh"));
}

/* ------------------------------ 按任务类型的质量（批 4-A） ------------------------------ */

/**
 * 质量闭环（评估批 4）：**哪个任务类型产出的提案最容易被拒、被就地改、被什么理由拒**。
 *
 * 与来源度量同一套口径（acceptanceRate / expiredRate 复用），只是按 `taskKind`
 * 分组——来源回答"从哪派发更可信"，这里回答"改哪个 kind 的提示词最值得"。
 *
 * 三个信号：
 *   - 签收率：拒绝多了 → 提示词目标 / 工具面偏了；
 *   - 接受时被编辑率：需要人改 → 产出质量还差一口气；
 *   - 拒绝原因 Top：直接指向改哪一段（不准 / 范围过大 / 已手动处理…）。
 * 纯函数，页面把近 30 天的提案行喂进来（不碰 prisma）。
 */

export interface KindQualityRow {
  /** 产提案的任务类型（历史脏值归到 unknown）。 */
  taskKind: string;
  status: string;
  editedAtReview: boolean;
  rejectReason: string | null;
}

export interface KindQuality {
  taskKind: TaskKind | "unknown";
  label: string;
  proposals: number;
  accepted: number;
  rejected: number;
  pending: number;
  stale: number;
  acceptanceRate: number | null;
  /** 接受时被就地编辑的比例（accepted 为分母）；无样本为 null。 */
  editedRate: number | null;
  /** 拒绝原因 Top（按次数降序，最多 2 条）：直接可执行的质量信号。 */
  topRejectReasons: Array<{ reason: RejectReason; label: string; count: number }>;
}

const UNKNOWN_KIND_LABEL = "未记录类型";

export function summarizeKindQuality(rows: readonly KindQualityRow[]): KindQuality[] {
  const buckets = new Map<TaskKind | "unknown", Omit<KindQuality, "label" | "acceptanceRate" | "editedRate" | "topRejectReasons"> & {
    acceptedEdited: number;
    rejectCounts: Map<RejectReason, number>;
  }>();

  const bucketOf = (raw: string) => {
    const key: TaskKind | "unknown" = isTaskKind(raw) ? raw : "unknown";
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        taskKind: key,
        proposals: 0,
        accepted: 0,
        rejected: 0,
        pending: 0,
        stale: 0,
        acceptedEdited: 0,
        rejectCounts: new Map(),
      };
      buckets.set(key, bucket);
    }
    return bucket;
  };

  for (const row of rows) {
    const bucket = bucketOf(row.taskKind);
    bucket.proposals += 1;
    if (row.status === "pending") bucket.pending += 1;
    else if (row.status === "stale") bucket.stale += 1;
    else if (row.status === "accepted") {
      bucket.accepted += 1;
      if (row.editedAtReview) bucket.acceptedEdited += 1;
    } else if (row.status === "rejected") {
      bucket.rejected += 1;
      if (isRejectReason(row.rejectReason)) {
        bucket.rejectCounts.set(
          row.rejectReason,
          (bucket.rejectCounts.get(row.rejectReason) ?? 0) + 1,
        );
      }
    }
  }

  return [...buckets.values()]
    .map((bucket) => ({
      taskKind: bucket.taskKind,
      label:
        bucket.taskKind === "unknown" ? UNKNOWN_KIND_LABEL : KIND_LABELS[bucket.taskKind],
      proposals: bucket.proposals,
      accepted: bucket.accepted,
      rejected: bucket.rejected,
      pending: bucket.pending,
      stale: bucket.stale,
      acceptanceRate: acceptanceRate([
        { status: "accepted", count: bucket.accepted },
        { status: "rejected", count: bucket.rejected },
      ]),
      editedRate:
        bucket.accepted > 0
          ? Math.round((bucket.acceptedEdited / bucket.accepted) * 100)
          : null,
      topRejectReasons: [...bucket.rejectCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh"))
        .slice(0, 2)
        .map(([reason, count]) => ({
          reason,
          label: REJECT_REASON_LABELS[reason],
          count,
        })),
    }))
    .sort((a, b) => b.proposals - a.proposals || a.label.localeCompare(b.label, "zh"));
}
