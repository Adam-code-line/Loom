/**
 * 批 3（运行时健壮性与并发）回归与守卫：
 *   - 协作式取消（标记 → runner 一步内退出）；取消路由覆盖 queued / running / awaiting_review；
 *   - 统一 SQL 抢占（去掉 LOOP_AGENT_SKIP_LOCKED 双路径）+ 同进程并发忙集；
 *   - 去重口径扩到 awaiting_review（代码 + 迁移索引）；
 *   - 提案 supersede+create 事务化 + pending 部分唯一索引；
 *   - progress 按子键合并写；失败原因结构化分类。
 */

import { readFileSync } from "node:fs";

import { check } from "./_harness";

import {
  AGENT_FAILURE_REASONS,
  FAILURE_CLASS,
  classifyFailure,
  isRetriableFailure,
  normalizeFailureReason,
} from "../src/lib/agent/types";
import { DEDUPE_TASK_STATUSES } from "../src/lib/agent/task-status";
import { TASK_TRANSITIONS, canTransition } from "../src/lib/agent/task-machine";

check(
  "协作式取消：running 可取消，且取消后不可再回活跃态",
  canTransition("running", "canceled") &&
    !canTransition("canceled", "running") &&
    !canTransition("canceled", "queued") &&
    TASK_TRANSITIONS.canceled.length === 0,
);

check(
  "取消路由：queued / awaiting_review 直接取消，running 只写请求标记（由 runner 退出）",
  (() => {
    const cancel = readFileSync("src/app/api/agent/tasks/[id]/cancel/route.ts", "utf8");
    return (
      cancel.includes('from: ["queued", "awaiting_review"]') &&
      cancel.includes("requestTaskCancel(") &&
      cancel.includes("cancelRunningTask(") &&
      cancel.includes("canceling: true") &&
      // 不再只允许 queued
      !cancel.includes("只能取消排队中的任务")
    );
  })(),
);

check(
  "runner 每步前检查取消；task-machine 提供标记查询与取消收口",
  (() => {
    const runner = readFileSync("src/lib/agent/runner.ts", "utf8");
    const machine = readFileSync("src/lib/agent/task-machine.ts", "utf8");
    return (
      runner.includes("isTaskCancelRequested(ctx.id)") &&
      runner.includes("cancelRunningTask(ctx.id)") &&
      machine.includes("export async function isTaskCancelRequested") &&
      machine.includes("export async function requestTaskCancel") &&
      machine.includes('data: { error: "canceled_by_user", leaseOwner: null }')
    );
  })(),
);

check(
  "统一 SQL 抢占：单一路径（SKIP LOCKED + 忙集 + 同 owner 互斥），旧双路径已删除",
  (() => {
    const queue = readFileSync("src/lib/agent/queue.ts", "utf8");
    const machine = readFileSync("src/lib/agent/task-machine.ts", "utf8");
    return (
      machine.includes("FOR UPDATE SKIP LOCKED") &&
      machine.includes("export async function claimNextQueuedTask") &&
      machine.includes('NOT IN (${PrismaNs.join(owners)})') &&
      queue.includes("claimNextQueuedTask(busyOwners, workerId)") &&
      !queue.includes("LOOM_AGENT_SKIP_LOCKED") &&
      !queue.includes("claimWithSkipLocked")
    );
  })(),
);

check(
  "同进程并发：LOOM_AGENT_CONCURRENCY（默认 1，上限 4）+ 多协程共享忙集",
  (() => {
    const worker = readFileSync("src/lib/agent/worker.ts", "utf8");
    return (
      worker.includes("LOOM_AGENT_CONCURRENCY") &&
      worker.includes("Math.min(Math.max(Math.floor(raw), 1), 4)") &&
      worker.includes("busyOwners: new Set()") &&
      worker.includes("state.busyOwners.add(task.ownerId)") &&
      worker.includes("state.busyOwners.delete(task.ownerId)") &&
      worker.includes("for (let slot = 0; slot < concurrency; slot += 1)")
    );
  })(),
);

check(
  "去重覆盖 awaiting_review：DEDUPE_TASK_STATUSES 与迁移索引同口径",
  (() => {
    const expected = ["queued", "running", "awaiting_review"];
    const actual = [...DEDUPE_TASK_STATUSES].sort();
    const queue = readFileSync("src/lib/agent/queue.ts", "utf8");
    const sql = readFileSync(
      "prisma/migrations/20261224100000_agent_cancel_and_dedupe/migration.sql",
      "utf8",
    );
    return (
      actual.join(",") === [...expected].sort().join(",") &&
      queue.includes("DEDUPE_TASK_STATUSES") &&
      sql.includes("'queued', 'running', 'awaiting_review'") &&
      sql.includes("AgentProposal_pending_target_kind_key") &&
      sql.includes('"cancelRequestedAt"')
    );
  })(),
);

check(
  "提案原子化：supersede + create 同事务，P2002 冲突重跑一次",
  (() => {
    const proposals = readFileSync("src/lib/agent/proposals.ts", "utf8");
    return (
      proposals.includes("prisma.$transaction(") &&
      proposals.includes("await tx.agentProposal.updateMany(") &&
      proposals.includes("return tx.agentProposal.create(") &&
      proposals.includes("isPendingUniqueViolation(e)") &&
      proposals.includes("row = await createInTx();")
    );
  })(),
);

check(
  "progress 按子键合并写（不覆盖 output 里的其它键）",
  (() => {
    const queue = readFileSync("src/lib/agent/queue.ts", "utf8");
    const marker = queue.indexOf("export async function updateTaskProgress");
    const snippet = queue.slice(marker, marker + 1100);
    return (
      marker > 0 &&
      snippet.includes("select: { output: true, status: true }") &&
      snippet.includes("JSON.parse(row.output)") &&
      snippet.includes("JSON.stringify({ ...prev, stats })")
    );
  })(),
);

check(
  "失败原因结构化：枚举 + 分类矩阵穷尽，重试判定只认 transient",
  (() => {
    const allClassified = AGENT_FAILURE_REASONS.every(
      (reason) => FAILURE_CLASS[reason] !== undefined,
    );
    return (
      allClassified &&
      classifyFailure("timeout").class === "transient" &&
      classifyFailure("provider_error: 502").reason === "provider_error" &&
      classifyFailure("provider_error: 502").class === "transient" &&
      classifyFailure("budget_tokens").class === "budget" &&
      classifyFailure("model_no_tools").class === "config" &&
      classifyFailure("proposal_error: x").reason === "proposal_error" &&
      classifyFailure("whatever").reason === "unknown" &&
      normalizeFailureReason("idle_no_tools") === "idle_no_tools" &&
      isRetriableFailure("timeout") &&
      isRetriableFailure("provider_error: 500") &&
      isRetriableFailure("lease_expired") &&
      !isRetriableFailure("budget_tokens") &&
      !isRetriableFailure("model_no_tools") &&
      !isRetriableFailure("idle_no_tools")
    );
  })(),
);

check(
  "步骤事件带耗时与错误分类（成功 ms / 失败 outcome + errorClass）",
  (() => {
    const loop = readFileSync("src/lib/agent/run-loop.ts", "utf8");
    return (
      loop.includes("const stepStartedAt = Date.now()") &&
      loop.includes("ms: Date.now() - stepStartedAt") &&
      loop.includes("classifyFailure(reason).class") &&
      loop.includes('outcome: isTimeout ? "timeout" : "provider_error"')
    );
  })(),
);
