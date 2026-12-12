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
  it("任务台不再从 take: 30 推导活跃任务", () => {
    const source = readFileSync("src/app/today/TasksWorkbench.tsx", "utf8");
    expect(source).toContain("loadTaskBoard(");
    expect(source).not.toContain("take: 30");
    expect(source).not.toContain("const ACTIVE_STATUSES");
  });

  it("对话任务卡不再维护自己的状态文案表", () => {
    const source = readFileSync("src/components/chat/ChatTaskCard.tsx", "utf8");
    expect(source).toContain("taskStatusMeta(");
    expect(source).not.toContain("const STATUS_LABELS");
  });
});
