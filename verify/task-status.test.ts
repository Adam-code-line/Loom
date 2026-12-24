import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  ACTIVE_TASK_STATUSES,
  IN_FLIGHT_TASK_STATUSES,
  RERUNNABLE_TASK_STATUSES,
  TASK_STATUS_META,
  isActiveTaskStatus,
  isInFlightTaskStatus,
  taskStatusMeta,
} from "../src/lib/agent/task-status";
import { TASK_STATUSES } from "../src/lib/agent/types";

describe("任务状态元数据穷尽", () => {
  it("每个 TaskStatus 都有文案与分组", () => {
    expect(Object.keys(TASK_STATUS_META).sort()).toEqual([...TASK_STATUSES].sort());
    for (const status of TASK_STATUSES) {
      expect(TASK_STATUS_META[status].label.length).toBeGreaterThan(0);
      expect(TASK_STATUS_META[status].group.length).toBeGreaterThan(0);
    }
  });

  it("活跃 = 在跑 + 待签收 + 失败；过期不算活跃", () => {
    expect([...ACTIVE_TASK_STATUSES].sort()).toEqual(
      ["awaiting_review", "failed", "queued", "running"].sort(),
    );
    expect(isActiveTaskStatus("failed")).toBe(true);
    expect(isActiveTaskStatus("expired")).toBe(false);
    expect(isActiveTaskStatus("done")).toBe(false);
  });

  it("在跑只包含 queued / running", () => {
    expect([...IN_FLIGHT_TASK_STATUSES]).toEqual(["queued", "running"]);
    expect(isInFlightTaskStatus("awaiting_review")).toBe(false);
  });

  it("未知历史状态集中降级，不当作活跃、不触发轮询", () => {
    const meta = taskStatusMeta("legacy_unknown");
    expect(meta.label).toBe("已派发");
    expect(isActiveTaskStatus("legacy_unknown")).toBe(false);
    expect(isInFlightTaskStatus("legacy_unknown")).toBe(false);
  });

  it("过期与失败都允许重跑", () => {
    expect([...RERUNNABLE_TASK_STATUSES].sort()).toEqual(
      ["canceled", "expired", "failed"].sort(),
    );
  });
});

describe("任务台读模型守卫", () => {
  it("任务台不再从 take: 30 推导活跃任务，并与对话右栏共享卡片读模型", () => {
    const source = readFileSync("src/app/today/TasksWorkbench.tsx", "utf8");
    expect(source).toContain("loadTaskBoardCards(");
    expect(source).not.toContain("take: 30");
    expect(source).not.toContain("const ACTIVE_STATUSES");
    expect(source).not.toContain("const STATUS_DOT");
    expect(source).toContain("taskStatusDotClass(");
  });

  it("对话任务卡不再维护自己的状态文案表", () => {
    const source = readFileSync("src/components/chat/ChatTaskCard.tsx", "utf8");
    expect(source).toContain("taskStatusMeta(");
    expect(source).not.toContain("const STATUS_LABELS");
  });

  it("已重跑取代的旧失败任务退出待处理：重跑写入取代标记，任务台只把它们放历史", () => {
    const rerun = readFileSync("src/lib/agent/rerun.ts", "utf8");
    // 取代标记的唯一写入口在 task-machine（批 2 状态机收口）。
    const machine = readFileSync("src/lib/agent/task-machine.ts", "utf8");
    const overview = readFileSync("src/lib/agent/work-overview.ts", "utf8");
    const workbench = readFileSync("src/app/today/TasksWorkbench.tsx", "utf8");
    expect(machine).toContain("supersededByTaskId: newTaskId");
    expect(rerun).toContain("await markTaskSuperseded(task, created.id)");
    expect(overview).toContain("supersededByTaskId: null");
    expect(overview).toContain("{ supersededByTaskId: { not: null } }");
    expect(workbench).toContain('superseded ? "已重试"');
    expect(workbench).toContain("!task.supersededByTaskId && isActiveTaskStatus(task.status)");
  });
});

describe("任务台界面稳定性契约", () => {
  const today = readFileSync("src/app/today/page.tsx", "utf8");
  const board = readFileSync("src/app/today/TasksWorkbench.tsx", "utf8");
  const review = readFileSync("src/components/tasks/ProposalReview.tsx", "utf8");
  const autoRefresh = readFileSync("src/components/tasks/TaskAutoRefresh.tsx", "utf8");
  const workOverview = readFileSync("src/lib/agent/work-overview.ts", "utf8");

  it("两个标签共享宽度，当前审阅区位于动态建议和任务状态之前", () => {
    expect(today).toContain("max-w-6xl");
    expect(today).not.toContain("max-w-5xl");
    expect(board).toContain("max-w-6xl");
    expect(today.indexOf('aria-labelledby="today-pending"')).toBeLessThan(
      today.indexOf("<SuggestionBar"),
    );
    expect(board.indexOf('id="review"')).toBeLessThan(
      board.indexOf('aria-labelledby="work-tasks"'),
    );
  });

  it("指标不随有无数据卸载，新增草稿也不会推动待签收提案", () => {
    expect(board).toContain('value: String(overview.counts.pendingProposals)');
    expect(board).toContain('value: String(board.inFlightCount)');
    expect(board).not.toContain("metrics.length > 0");
    expect(workOverview).toContain("inFlightCount,");
    expect(workOverview).toContain("status: { in: [...IN_FLIGHT_TASK_STATUSES] }");
    expect(board.indexOf("{pendingViews.length > 0")).toBeLessThan(
      board.indexOf("{inboxItems.length > 0"),
    );
  });

  it("签收反馈不挤占列表，退出过渡尊重减少动效且失败项保持可见", () => {
    expect(review).toContain("toast.success");
    expect(review).toContain("toast.error");
    expect(review).toContain("grid-rows-[0fr]");
    expect(review).toContain("prefers-reduced-motion: reduce");
    expect(review).not.toContain("setNotice");
    expect(review).toContain('result.status === "accepted" || result.status === "stale"');
  });

  it("自动刷新避开后台标签页并阻止刷新重入", () => {
    expect(autoRefresh).toContain("document.hidden");
    expect(autoRefresh).toContain("useTransition");
    expect(autoRefresh).toContain("if (document.hidden || refreshing) return");
  });
});
