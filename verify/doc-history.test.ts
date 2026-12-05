/**
 * 文档撤销栈回归（编辑器升级方案 P0）：
 *
 *   npx vitest run verify/doc-history.test.ts
 *
 * 撤销是"用户最后一道心理防线"，错一条就丢内容。这里锁纯函数语义：
 * 快照时机（操作前）、批量合并（同源 1s 窗口）、重做链作废时机。
 */
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DocHistory } from "../src/lib/documents/doc-history";
import {
  AUTO_SNAPSHOT_INTERVAL_MS,
  AUTO_SNAPSHOT_MIN_CHARS,
  shouldAutoSnapshot,
} from "../src/lib/documents/revisions";

afterEach(() => vi.useRealTimers());

describe("DocHistory", () => {
  it("undo/redo 精确往返：撤销恢复操作前内容，重做恢复撤销前内容", () => {
    const h = new DocHistory();
    h.push("v0", "delete");
    const back = h.undo("v1");
    expect(back).toBe("v0");
    expect(h.canUndo).toBe(false);
    expect(h.redo("v0")).toBe("v1");
    expect(h.canRedo).toBe(false);
  });

  it("空栈 undo / 空 future redo 返回 null，内容不动", () => {
    const h = new DocHistory();
    expect(h.undo("v0")).toBeNull();
    expect(h.redo("v0")).toBeNull();
  });

  it("同源 1 秒内连续操作合并：连删两块一次退回删之前", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const h = new DocHistory();
    h.push("v0", "delete");
    vi.setSystemTime(1500);
    h.push("v1", "delete"); // 合并进上一条
    // 两次删除后 undo 一次应直接回到 v0（不是 v1）。
    expect(h.undo("v2")).toBe("v0");
  });

  it("窗口从第一条起算不滚动：超过 1 秒的后续操作断开成独立一条", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const h = new DocHistory();
    h.push("v0", "delete");
    vi.setSystemTime(3000); // 距第一条 > 1s
    h.push("v1", "delete");
    // 退两次：第一退回 v1（第二批前），第二退回 v0。
    expect(h.undo("v2")).toBe("v1");
    expect(h.undo("v1")).toBe("v0");
  });

  it("不同来源不合并：删除后紧跟的面板保存是两条", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const h = new DocHistory();
    h.push("v0", "delete");
    vi.setSystemTime(1100);
    h.push("v1", "patch");
    expect(h.undo("v2")).toBe("v1");
    expect(h.undo("v1")).toBe("v0");
  });

  it("undo 后执行新操作，重做链作废", () => {
    const h = new DocHistory();
    h.push("v0", "delete");
    expect(h.undo("v1")).toBe("v0");
    h.push("v1", "insert"); // 新操作
    expect(h.redo("v0")).toBeNull();
  });

  it("自动快照：首次非空必存，空文档不存", () => {
    expect(
      shouldAutoSnapshot({ now: 0, lastAt: null, lastContent: null, content: "第一版内容" }),
    ).toBe(true);
    expect(shouldAutoSnapshot({ now: 0, lastAt: null, lastContent: null, content: "" })).toBe(
      false,
    );
  });

  it("自动快照：未满 10 分钟且改动不足 200 字不写库", () => {
    expect(
      shouldAutoSnapshot({
        now: AUTO_SNAPSHOT_INTERVAL_MS - 1,
        lastAt: 0,
        lastContent: "上一版",
        content: "上一版加一点",
      }),
    ).toBe(false);
  });

  it("自动快照：满 10 分钟且内容变了 → 存", () => {
    expect(
      shouldAutoSnapshot({
        now: AUTO_SNAPSHOT_INTERVAL_MS,
        lastAt: 0,
        lastContent: "上一版",
        content: "这一版不同了",
      }),
    ).toBe(true);
  });

  it("自动快照：长度差 ≥200 字立即存（大段粘贴不用等 10 分钟）", () => {
    expect(
      shouldAutoSnapshot({
        now: 1,
        lastAt: 0,
        lastContent: "短",
        content: "长".repeat(AUTO_SNAPSHOT_MIN_CHARS + 1),
      }),
    ).toBe(true);
  });

  it("自动快照：内容没变不重复写", () => {
    expect(
      shouldAutoSnapshot({
        now: AUTO_SNAPSHOT_INTERVAL_MS * 2,
        lastAt: 0,
        lastContent: "同一份",
        content: "同一份",
      }),
    ).toBe(false);
  });

  it("深度上限 50：超出丢最旧", () => {
    const h = new DocHistory();
    for (let i = 0; i < 55; i++) {
      h.push(`v${i}`, `op-${i}`); // 不同 source 强制逐条入栈
    }
    let steps = 0;
    let current = "v55";
    for (;;) {
      const back = h.undo(current);
      if (back === null) break;
      current = back;
      steps++;
    }
    expect(steps).toBe(50);
  });
});

describe("DocEditor 撤销入口", () => {
  it("按钮只在源码模式出现，可用态也跟源码模式走（不得反向写成 !sourceMode）", () => {
    const src = readFileSync("src/components/docs/DocEditor.tsx", "utf8");
    expect(src).toContain("sourceMode && history.canUndo");
    expect(src).toContain("sourceMode && history.canRedo");
    expect(src).not.toContain("!sourceMode && history.canUndo");
  });
});
