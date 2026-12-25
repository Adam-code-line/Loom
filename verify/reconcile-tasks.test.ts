/**
 * 卡住的待签收任务收敛（第 2 步：失败/无法签收任务的终态与清理）。
 *
 * 契约：awaiting_review 的任务不能在提案全部处理完后仍永久挂着；
 * 超期未签收的要连提案一起过期。这里用纯函数 classifyStuckTasks 把口径焊死。
 */
import { readFileSync } from "node:fs";

import { check } from "./_harness";

import { REVIEW_TTL_DAYS, classifyStuckTasks } from "../src/lib/agent/types";

const NOW = Date.UTC(2025, 11, 6, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(NOW - n * DAY);

check(
  "提案已全部接受/拒绝：任务收尾为 done",
  (() => {
    const plan = classifyStuckTasks(
      [
        { id: "a", finishedAt: daysAgo(1), pending: 0, accepted: 1, rejected: 0 },
        { id: "b", finishedAt: daysAgo(1), pending: 0, accepted: 0, rejected: 2 },
      ],
      NOW,
    );
    return (
      plan.doneIds.length === 2 &&
      plan.expiredIds.length === 0 &&
      plan.expireProposalTaskIds.length === 0
    );
  })(),
  "复核结束后不应继续占用待处理",
);

check(
  "提案只剩失效/被取代：任务收尾为 expired",
  (() => {
    const plan = classifyStuckTasks(
      [{ id: "a", finishedAt: daysAgo(1), pending: 0, accepted: 0, rejected: 0 }],
      NOW,
    );
    return (
      plan.expiredIds.length === 1 &&
      plan.doneIds.length === 0 &&
      plan.expireProposalTaskIds.length === 0
    );
  })(),
  "没有人工动作、提案全失效的任务不能算完成",
);

check(
  "仍有待签收且超过保留期：提案置失效 + 任务过期",
  (() => {
    const plan = classifyStuckTasks(
      [{ id: "a", finishedAt: daysAgo(REVIEW_TTL_DAYS + 1), pending: 2, accepted: 0, rejected: 0 }],
      NOW,
    );
    return (
      plan.expiredIds[0] === "a" &&
      plan.expireProposalTaskIds[0] === "a" &&
      plan.doneIds.length === 0
    );
  })(),
  "无法签收的任务不能无限期挂在待处理",
);

check(
  "仍有待签收但在保留期内：原样等待",
  (() => {
    const plan = classifyStuckTasks(
      [{ id: "a", finishedAt: daysAgo(1), pending: 2, accepted: 0, rejected: 0 }],
      NOW,
    );
    return (
      plan.doneIds.length === 0 &&
      plan.expiredIds.length === 0 &&
      plan.expireProposalTaskIds.length === 0
    );
  })(),
  "还没到期的待签收任务不应被提前清掉",
);

check(
  "finishedAt 缺失视为超期（脏行回收）",
  (() => {
    const plan = classifyStuckTasks(
      [{ id: "a", finishedAt: null, pending: 1, accepted: 0, rejected: 0 }],
      NOW,
    );
    return plan.expiredIds[0] === "a" && plan.expireProposalTaskIds[0] === "a";
  })(),
  "缺 finishedAt 的历史脏行也要能收口",
);

check(
  "进入 awaiting_review 必须写 finishedAt（否则新任务被当成超期脏行立刻过期）",
  (() => {
    const queue = readFileSync("src/lib/agent/queue.ts", "utf8");
    const start = queue.indexOf("export async function finishAgentTask");
    const end = queue.indexOf("export async function failAgentTask");
    const fn = start >= 0 && end > start ? queue.slice(start, end) : "";
    // 状态机只在终态写 finishedAt，awaiting_review 的产出时刻只能由这里落库；
    // 漏写会让巡检把刚跑完的待签收任务判为「缺少 finishedAt」→ 提案全标 stale。
    return fn.includes("finishedAt");
  })(),
  "待签收任务的保留期起点不能丢",
);
