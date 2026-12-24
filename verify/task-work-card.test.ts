/**
 * 对话内任务工作卡（docs/05-对话与Agent/任务对话与对话内任务交互方案.md P2）。
 *
 * 锁四类契约：
 *   1. 步骤事件摘要纯函数（工具名 → 人话、去重、截断）；
 *   2. 事件写入点：runner 每步写 step，终态路径写 finish（完成 / 失败 / 取消）；
 *   3. 状态 / 提案接口分工：轻量状态带事件与摘要，提案按需拉取且复用装配器；
 *   4. 任务卡复用工作台提案列表与任务图标，不复刻第二套审阅。
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  MAX_TASK_EVENT_SUMMARY,
  clampTaskEventSummary,
  isTaskEventType,
  summarizeStepEvent,
} from "../src/lib/agent/task-events";

const root = process.cwd();
const read = (relative: string) => readFileSync(path.join(root, relative), "utf8");

describe("任务事件摘要（纯函数）", () => {
  it("工具名翻译成人话，重复工具只报一次", () => {
    expect(
      summarizeStepEvent(1, ["list_docs", "read_doc", "read_doc"]),
    ).toBe("第 1 步 · 翻阅文档清单、阅读文档");
  });

  it("含 finish_task 即视为收尾提交，不再堆其他动作", () => {
    expect(summarizeStepEvent(3, ["read_doc", "finish_task"])).toBe(
      "第 3 步 · 收尾提交",
    );
  });

  it("一步没有调工具 → 整理思路；未知工具原样保留", () => {
    expect(summarizeStepEvent(2, [])).toBe("第 2 步 · 整理思路");
    expect(summarizeStepEvent(4, ["some_future_tool"])).toBe(
      "第 4 步 · some_future_tool",
    );
  });

  it("摘要压成单行并截断到上限；类型只认 step / finish", () => {
    const long = `第一行\n第二行 ${"字".repeat(MAX_TASK_EVENT_SUMMARY + 20)}`;
    const clamped = clampTaskEventSummary(long);
    expect(clamped.length).toBe(MAX_TASK_EVENT_SUMMARY);
    expect(clamped).not.toContain("\n");
    expect(clamped.endsWith("…")).toBe(true);
    expect(isTaskEventType("step")).toBe(true);
    expect(isTaskEventType("finish")).toBe(true);
    expect(isTaskEventType("other")).toBe(false);
  });
});

describe("P2 源码契约", () => {
  it("运行中每步写 step；活动状态终态都写 finish", () => {
    const runner = read("src/lib/agent/runner.ts");
    expect(runner).toContain("appendTaskEvent");
    expect(runner).toContain("summarizeStepEvent");

    // appendTaskEvent 的实现迁到 task-timeline（queue 仍 re-export 兼容调用点）；
    // 终态时间线统一由 task-machine 的 transitionTask(taskEvent) 写入。
    const timeline = read("src/lib/agent/task-timeline.ts");
    expect(timeline).toContain("export async function appendTaskEvent");
    const queue = read("src/lib/agent/queue.ts");
    expect(queue).toContain('export { appendTaskEvent } from "./task-timeline"');
    expect(queue).toContain('await transitionTask({');
    expect(queue).toContain("taskEvent:");

    const machine = read("src/lib/agent/task-machine.ts");
    expect(machine).toContain("await appendTaskEvent(input.taskId");
    // 失败文案在调用方（queue 的 failAgentTask）拼装后交给 transitionTask。
    expect(queue).toContain("失败：");

    const cancel = read("src/app/api/agent/tasks/[id]/cancel/route.ts");
    expect(cancel).toContain('taskEvent: "已取消"');

    const rerun = read("src/lib/agent/rerun.ts");
    expect(rerun).toContain("attachTaskToConversation");
  });

  it("状态接口保持轻量：带事件 / 摘要 / 提案计数，支持 after 游标", () => {
    const status = read("src/app/api/agent/tasks/[id]/status/route.ts");
    expect(status).toContain("agentTaskEvent");
    expect(status).toContain("supersededByTaskId");
    expect(status).toContain("after");
    expect(status).toContain("proposals: { total, pending }");
    // 状态接口不返回提案正文：提案走独立接口。
    expect(status).not.toContain("loadPendingProposalViewsForTask");
  });

  it("提案接口复用共享装配器，三处共用同一份文档 id 收集", () => {
    const route = read("src/app/api/agent/tasks/[id]/proposals/route.ts");
    expect(route).toContain("loadPendingProposalViewsForTask");

    const loader = read("src/lib/agent/proposal-views.server.ts");
    expect(loader).toContain("toPendingProposalView");
    expect(loader).toContain("collectProposalDocIds");
    expect(loader).toContain("loadVisibility");

    const views = read("src/lib/agent/views.ts");
    expect(views).toContain("export function collectProposalDocIds");
    expect(read("src/app/tasks/[id]/page.tsx")).toContain("collectProposalDocIds");
    expect(read("src/app/today/TasksWorkbench.tsx")).toContain(
      "collectProposalDocIds",
    );
  });

  it("任务卡复用 ProposalReviewList 与共享图标，内嵌审阅不写第二套", () => {
    const card = read("src/components/chat/ChatTaskCard.tsx");
    expect(card).toContain("ProposalReviewList");
    expect(card).toContain("taskKindIcon");
    expect(card).toContain("fetchTaskStatus");
    expect(card).toContain("fetchTaskProposals");
    expect(card).toContain("refetchInterval");
    expect(card).toContain("isInFlightTaskStatus");
    expect(card).toContain("TaskRerunButton");
    expect(card).toContain("supersededByTaskId");
    expect(card).toContain("/cancel");

    const review = read("src/components/tasks/ProposalReview.tsx");
    expect(review).toContain("export function ProposalReviewList");
    expect(review).toContain("onChanged");
  });
});
