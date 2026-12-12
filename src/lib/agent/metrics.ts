import {
  TASK_SOURCE_LABELS,
  isTaskSource,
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
