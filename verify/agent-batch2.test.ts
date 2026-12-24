/**
 * 批 2（架构收敛）回归与守卫：
 *   - task-machine 迁移矩阵（终态不可回溯 / 合法迁移）；
 *   - PROPOSAL_DEFS 表驱动（labels / risk / requiresTargetDoc / summarize 单源）；
 *   - TaskDefinition 扩展元数据派生（chatPrompt / resultCopy / autoFileReport / dedupe / schedule / tools）。
 */

import { readFileSync } from "node:fs";

import { check } from "./_harness";

import {
  AGENT_TOOL_NAMES,
  DEDUPE_KINDS,
  FINISH_TOOL,
  SCHEDULED_KINDS,
  TASK_DEFINITIONS,
  TASK_KINDS,
  taskDefinition,
} from "../src/lib/agent/definitions";
import {
  LOW_RISK_PROPOSAL_KINDS,
  PROPOSAL_DEFS,
  PROPOSAL_KIND_LABELS,
  isLowRiskProposalKind,
  parseProposalPayload,
  proposalDefinition,
} from "../src/lib/agent/proposal-defs";
import {
  TASK_TRANSITIONS,
  canTransition,
  isTerminalTaskStatus,
} from "../src/lib/agent/task-machine";
import { TASK_STATUSES } from "../src/lib/agent/types";

check(
  "task-machine 迁移矩阵：只允许表中迁移，终态不可回溯",
  (() => {
    const required: Array<[Parameters<typeof canTransition>[0], Parameters<typeof canTransition>[1]]> = [
      ["queued", "running"],
      ["queued", "canceled"],
      ["running", "done"],
      ["running", "awaiting_review"],
      ["running", "failed"],
      ["running", "queued"],
      ["awaiting_review", "done"],
      ["awaiting_review", "expired"],
    ];
    const terminals = TASK_STATUSES.filter((status) => isTerminalTaskStatus(status));
    return (
      required.every(([from, to]) => canTransition(from, to)) &&
      !canTransition("queued", "done") &&
      !canTransition("awaiting_review", "running") &&
      terminals.every(
        (status) =>
          TASK_TRANSITIONS[status].length === 0 &&
          TASK_STATUSES.every((to) => !canTransition(status, to)),
      ) &&
      ["done", "failed", "canceled", "expired"].every((status) =>
        terminals.includes(status as (typeof terminals)[number]),
      )
    );
  })(),
);

check(
  "task-machine 唯一入口：队列 / 清理 / 签收 / 取消 / 重跑都经 task-machine 迁移",
  (() => {
    const queue = readFileSync("src/lib/agent/queue.ts", "utf8");
    const cleanup = readFileSync("src/lib/agent/cleanup.ts", "utf8");
    const review = readFileSync("src/lib/agent/review.ts", "utf8");
    const cancel = readFileSync("src/app/api/agent/tasks/[id]/cancel/route.ts", "utf8");
    const rerun = readFileSync("src/lib/agent/rerun.ts", "utf8");
    return (
      queue.includes("transitionTask(") &&
      cleanup.includes("transitionTasks(") &&
      review.includes("settleReviewedTask(") &&
      cancel.includes("transitionTask(") &&
      rerun.includes("markTaskSuperseded(") &&
      // 直接写状态的旧路径不应复活
      !cancel.includes("prisma.agentTask.updateMany") &&
      !rerun.includes("prisma.agentTask.updateMany") &&
      !cleanup.includes('status: "expired"') &&
      !review.includes("prisma.agentTask.updateMany")
    );
  })(),
);

check(
  "PROPOSAL_DEFS：每个 kind 都有 label / risk / requiresTargetDoc / schema / summarize",
  (() => {
    const kinds = Object.keys(PROPOSAL_DEFS);
    return (
      kinds.length === 7 &&
      kinds.every((kind) => {
        const def = proposalDefinition(kind);
        return (
          Boolean(def) &&
          Boolean(PROPOSAL_KIND_LABELS[kind as keyof typeof PROPOSAL_KIND_LABELS]) &&
          (def!.risk === "low" || def!.risk === "review") &&
          typeof def!.requiresTargetDoc === "boolean" &&
          typeof def!.summarize === "function" &&
          def!.schema !== undefined
        );
      }) &&
      // 低风险名单由表派生，不另写第二份
      LOW_RISK_PROPOSAL_KINDS.slice().sort().join(",") ===
        ["link_suggestions", "move", "tag_suggestions"].join(",") &&
      isLowRiskProposalKind("tag_suggestions") &&
      isLowRiskProposalKind("move") &&
      isLowRiskProposalKind("link_suggestions") &&
      !isLowRiskProposalKind("new_doc") &&
      !isLowRiskProposalKind("edit_doc") &&
      !isLowRiskProposalKind("wiki_structure")
    );
  })(),
);

check(
  "PROPOSAL_DEFS.summarize 与 parseProposalPayload 生效（表驱动）",
  (() => {
    const tags = parseProposalPayload(
      "tag_suggestions",
      JSON.stringify({ add: ["a"], remove: [] }),
    );
    const move = parseProposalPayload("move", JSON.stringify({ folderId: "f1" }));
    const bad = parseProposalPayload("edit_doc", "{not-json");
    return (
      Boolean(tags) &&
      Boolean(move) &&
      bad === null &&
      PROPOSAL_DEFS.new_doc.summarize(
        { title: "T", content: "hello **world**", tags: [], sourceDocIds: [] },
        { docTitle: "", kindLabel: "新建文档", rationale: "r" },
      ).title === "T" &&
      PROPOSAL_DEFS.tag_suggestions.summarize(
        { add: ["a"], remove: ["b"] },
        { docTitle: "D", kindLabel: "标签建议", rationale: "why" },
      ).detail === "+1 / -1 个标签 · why"
    );
  })(),
);

check(
  "TaskDefinition 扩展元数据完备：chatPrompt / iconKey / resultCopy / autoFileReport / dedupe / schedule",
  (() => {
    return (
      TASK_KINDS.every((kind) => {
        const def = TASK_DEFINITIONS[kind];
        return (
          Boolean(def.chatPrompt) &&
          Boolean(def.iconKey) &&
          Boolean(def.resultCopy.done) &&
          Boolean(def.resultCopy.pending) &&
          Boolean(def.resultCopy.docCta) &&
          Object.prototype.hasOwnProperty.call(def, "autoFileReport") &&
          (def.tools as readonly string[]).every((tool) =>
            (AGENT_TOOL_NAMES as readonly string[]).includes(tool),
          ) &&
          (def.tools as readonly string[]).includes(FINISH_TOOL)
        );
      }) &&
      taskDefinition("daily_brief").autoFileReport === "brief" &&
      taskDefinition("lint_audit").autoFileReport === "analysis" &&
      taskDefinition("custom").autoFileReport === null &&
      DEDUPE_KINDS.slice().sort().join(",") === ["daily_brief", "lint_audit"].join(",") &&
      SCHEDULED_KINDS.slice().sort().join(",") === ["daily_brief", "lint_audit"].join(",")
    );
  })(),
);

check(
  "任务元数据派生单源：results / chat-prompts / reports / scheduler / icon 不再各写列表",
  (() => {
    const results = readFileSync("src/lib/agent/results.ts", "utf8");
    const prompts = readFileSync("src/lib/agent/chat-prompts.ts", "utf8");
    const reports = readFileSync("src/lib/agent/reports.ts", "utf8");
    const scheduler = readFileSync("src/lib/agent/scheduler.ts", "utf8");
    const visual = readFileSync("src/components/tasks/task-kind-visual.ts", "utf8");
    return (
      results.includes("TASK_DEFINITIONS") &&
      !results.includes("const COPY") &&
      prompts.includes("TASK_DEFINITIONS") &&
      !prompts.includes("帮我整理一下收件箱里的草稿") &&
      reports.includes("TASK_DEFINITIONS") &&
      !reports.includes('Record<TaskKind, "brief" | "analysis"') &&
      scheduler.includes("SCHEDULED_KINDS") &&
      scheduler.includes("prefsGate") &&
      visual.includes("TASK_DEFINITIONS") &&
      visual.includes("iconKey") &&
      !visual.includes('const TASK_KIND_ICONS: Record<TaskKind, LucideIcon> = {')
    );
  })(),
);

check(
  "runner / tools 已拆分且职责边界清晰（策略 / 终态 / 循环 / 工具分域）",
  (() => {
    const runner = readFileSync("src/lib/agent/runner.ts", "utf8");
    const loop = readFileSync("src/lib/agent/run-loop.ts", "utf8");
    const finalize = readFileSync("src/lib/agent/run-finalize.ts", "utf8");
    const policy = readFileSync("src/lib/agent/run-policy.ts", "utf8");
    const readTool = readFileSync("src/lib/agent/tools/read.ts", "utf8");
    const runnerNoLoop = readFileSync("src/lib/agent/runner.ts", "utf8");
    return (
      // 单步模型调用只在 run-loop
      loop.includes("provider.streamChat(") &&
      !runnerNoLoop.includes("provider.streamChat(") &&
      loop.includes("applyStepUsage(") &&
      // 终态判定只在 run-finalize
      finalize.includes("finishPartial") &&
      finalize.includes("finishSuccess") &&
      finalize.includes("canSoftLand") &&
      // 预算策略只在 run-policy
      policy.includes("planBudgetStep(") &&
      policy.includes("createReadPolicy(") &&
      // read 工具只通过 readPolicy 感知门控
      readTool.includes("readPolicy.canFullRead()") &&
      !readTool.includes("wrapUp") &&
      !readTool.includes("maxTokens") &&
      // AgentRunState 已退役为 RunContext + RunLedger
      !runner.includes("AgentRunState") &&
      runner.includes("createRunLedger()")
    );
  })(),
);
