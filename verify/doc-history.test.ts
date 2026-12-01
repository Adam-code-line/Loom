/**
 * 文档撤销栈回归（编辑器升级方案 P0）：
 *
 *   npx vitest run verify/doc-history.test.ts
 *
 * 撤销是"用户最后一道心理防线"，错一条就丢内容。这里锁纯函数语义：
 * 快照时机（操作前）、批量合并（同源 1s 窗口）、重做链作废时机。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocHistory } from "../src/lib/documents/doc-history";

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
