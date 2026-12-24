/**
 * 用户自定义任务模板的契约测试（批 5 A8）。
 *
 * 覆盖三件事：
 *   1. 模板解析严格（拼错的键 / 缺目标 / 坏 id / 坏时刻都要报错，不静默忽略）；
 *   2. 预算必须被钳到 `USER_TASK_BUDGET_LIMITS`（模板不能无上限烧 token）；
 *   3. 调度语义（daily / weekly + 时刻）由纯函数给出确定答案。
 */
import { describe, expect, it } from "vitest";

import { userTemplateDue } from "../src/lib/agent/scheduler";
import {
  clampUserTaskBudget,
  parseUserTaskTemplate,
  USER_TASK_BUDGET_LIMITS,
} from "../src/lib/agent/user-tasks";

describe("parseUserTaskTemplate", () => {
  it("最小模板：label + goal，id 取自文件名，作用域为空、预算取默认", () => {
    const result = parseUserTaskTemplate({ label: "周报整理", goal: "把本周文档整理成周报" }, "weekly");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.template.id).toBe("weekly");
    expect(result.template.scope).toEqual({});
    expect(result.template.budget).toEqual(clampUserTaskBudget({}));
    expect(result.template.schedule).toBeUndefined();
  });

  it("完整模板：作用域 / 预算 / 调度（weekly 缺省周一，at 缺省 08:00）", () => {
    const result = parseUserTaskTemplate(
      {
        id: "friday-tidy",
        label: "周五整理",
        goal: "整理「项目」目录",
        scope: { folderId: "f1", tag: "project", inboxOnly: true, sinceDays: 7 },
        budget: { maxSteps: 8, maxTokens: 60_000 },
        schedule: { cadence: "weekly" },
      },
      "ignored",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.template.id).toBe("friday-tidy");
    expect(result.template.scope).toEqual({
      folderId: "f1",
      tag: "project",
      inboxOnly: true,
      sinceDays: 7,
    });
    expect(result.template.budget.maxSteps).toBe(8);
    expect(result.template.budget.maxTokens).toBe(60_000);
    expect(result.template.schedule).toEqual({ cadence: "weekly", weekday: 1, at: "08:00" });
  });

  it("缺目标 / 未知键 / 坏 id / 坏时刻都要报错（静默丢字段会让作用域失效）", () => {
    expect(parseUserTaskTemplate({ label: "x" }, "ok" ).ok).toBe(false);
    expect(parseUserTaskTemplate({ label: "x", goal: "y", tool: ["read_doc"] }, "ok").ok).toBe(false);
    expect(parseUserTaskTemplate({ label: "x", goal: "y" }, "Bad Name").ok).toBe(false);
    expect(
      parseUserTaskTemplate({ label: "x", goal: "y", schedule: { cadence: "daily", at: "25:99" } }, "ok")
        .ok,
    ).toBe(false);
    expect(
      parseUserTaskTemplate({ label: "x", goal: "y", schedule: { cadence: "monthly" } }, "ok").ok,
    ).toBe(false);
  });
});

describe("clampUserTaskBudget", () => {
  it("缺省取 fallback，越界被钳到上下限", () => {
    expect(clampUserTaskBudget({})).toEqual({
      scanLimit: USER_TASK_BUDGET_LIMITS.scanLimit.fallback,
      maxSteps: USER_TASK_BUDGET_LIMITS.maxSteps.fallback,
      maxTokens: USER_TASK_BUDGET_LIMITS.maxTokens.fallback,
      maxContextTokens: USER_TASK_BUDGET_LIMITS.maxContextTokens.fallback,
      maxCompletionTokens: USER_TASK_BUDGET_LIMITS.maxCompletionTokens.fallback,
      timeoutMs: USER_TASK_BUDGET_LIMITS.timeoutMs.fallback,
    });
    const clamped = clampUserTaskBudget({
      scanLimit: 9999,
      maxSteps: 1,
      maxTokens: 10_000_000,
      timeoutMs: 1,
    });
    expect(clamped.scanLimit).toBe(USER_TASK_BUDGET_LIMITS.scanLimit.max);
    expect(clamped.maxSteps).toBe(USER_TASK_BUDGET_LIMITS.maxSteps.min);
    expect(clamped.maxTokens).toBe(USER_TASK_BUDGET_LIMITS.maxTokens.max);
    expect(clamped.timeoutMs).toBe(USER_TASK_BUDGET_LIMITS.timeoutMs.min);
  });

  it("非法值（NaN / 负数）回退 fallback，不把坏值带进任务预算", () => {
    const budget = clampUserTaskBudget({
      maxSteps: Number.NaN,
      maxTokens: -5,
    });
    expect(budget.maxSteps).toBe(USER_TASK_BUDGET_LIMITS.maxSteps.fallback);
    expect(budget.maxTokens).toBe(USER_TASK_BUDGET_LIMITS.maxTokens.fallback);
  });
});

describe("userTemplateDue", () => {
  const mondayMorning = new Date(2026, 11, 21, 9, 0, 0); // 2026-12-21 是周一
  const mondayEarly = new Date(2026, 11, 21, 7, 0, 0);
  const tuesdayMorning = new Date(2026, 11, 22, 9, 0, 0);

  it("daily：到点触发，未到点不触发", () => {
    expect(userTemplateDue(mondayMorning, { cadence: "daily", at: "08:00" })).toBe(true);
    expect(userTemplateDue(mondayEarly, { cadence: "daily", at: "08:00" })).toBe(false);
  });

  it("weekly：只在指定星期几 + 到点后触发", () => {
    expect(userTemplateDue(mondayMorning, { cadence: "weekly", weekday: 1, at: "08:00" })).toBe(
      true,
    );
    expect(userTemplateDue(tuesdayMorning, { cadence: "weekly", weekday: 1, at: "08:00" })).toBe(
      false,
    );
    expect(userTemplateDue(mondayEarly, { cadence: "weekly", weekday: 1, at: "08:00" })).toBe(false);
  });
});
