/**
 * 来源度量纯函数契约（docs/05-对话与Agent/对话与Agent边界收敛方案.md B4）。
 */
import { acceptanceRate, expiredRate, summarizeSourceStats } from "../src/lib/agent/metrics";

import { check } from "./_harness";

check(
  "签收率只算 accepted/(accepted+rejected)，不受 pending 与 stale 稀释",
  acceptanceRate([
    { status: "accepted", count: 3 },
    { status: "rejected", count: 1 },
    { status: "pending", count: 50 },
    { status: "stale", count: 20 },
    { status: "superseded", count: 5 },
  ]) === 75,
);

check(
  "没有已决样本时签收率返回 null，而不是 0",
  acceptanceRate([{ status: "pending", count: 3 }]) === null,
);

check(
  "失效率 = stale/(accepted+rejected+stale)，superseded 不计入",
  expiredRate([
    { status: "accepted", count: 6 },
    { status: "rejected", count: 2 },
    { status: "stale", count: 2 },
    { status: "superseded", count: 10 },
  ]) === 20,
);

check(
  "没有任何已决/失效样本时失效率返回 null",
  expiredRate([{ status: "pending", count: 4 }]) === null,
);


check(
  "按来源归组：派发数 / 提案数 / 待签收 / 签收率",
  (() => {
    const stats = summarizeSourceStats(
      [
        { source: "chat" },
        { source: "chat" },
        { source: "today" },
        { source: "doc" },
      ],
      [
        { source: "chat", status: "accepted" },
        { source: "chat", status: "accepted" },
        { source: "chat", status: "rejected" },
        { source: "chat", status: "pending" },
        { source: "today", status: "accepted" },
        { source: "doc", status: "rejected" },
      ],
    );
    const bySource = new Map(stats.map((row) => [row.source, row]));
    return (
      bySource.get("chat")?.tasks === 2 &&
      bySource.get("chat")?.proposals === 4 &&
      bySource.get("chat")?.pending === 1 &&
      bySource.get("chat")?.accepted === 2 &&
      bySource.get("chat")?.rejected === 1 &&
      bySource.get("chat")?.acceptedRate === 67 &&
      bySource.get("today")?.acceptedRate === 100 &&
      bySource.get("doc")?.acceptedRate === 0
    );
  })(),
);

check(
  "白名单外来源归入 unknown，排序按任务数降序",
  (() => {
    const stats = summarizeSourceStats(
      [{ source: "chat" }, { source: "chat" }, { source: "legacy" }],
      [],
    );
    return (
      stats[0].source === "chat" &&
      stats[0].tasks === 2 &&
      stats[1].source === "unknown" &&
      stats[1].label === "未标记" &&
      stats[1].acceptedRate === null
    );
  })(),
);

check(
  "没有已决样本时签收率为 null（不是 0%）",
  (() => {
    const stats = summarizeSourceStats([{ source: "today" }], [
      { source: "today", status: "pending" },
    ]);
    return stats[0].acceptedRate === null && stats[0].pending === 1;
  })(),
);
