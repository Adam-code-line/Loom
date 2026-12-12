/**
 * 通知中心合并口径守卫（对应 .trae/documents/通知中心与任务台轻量化_plan.md）。
 *
 * 锁住三件会随时间漂移的口径：
 *   1. 未读数 = 待签收提案 + 游标后新完成任务 + 未读协作（封顶 99）；
 *   2. 任务完成用「已见游标 + 7 天回看窗口」双重过滤，首次接入不涌历史；
 *   3. 分段：待处理 = 提案 + 失败任务，最近动态 = 完成任务 + 协作。
 */
import { describe, expect, it } from "vitest";

import {
  buildNotificationFeed,
  isActionable,
  isInformational,
  NOTIFICATION_BADGE_CAP,
  NOTIFICATION_TASK_WINDOW_MS,
  type FeedCollab,
  type FeedProposal,
  type FeedTask,
} from "../src/lib/notifications/feed";

const NOW = 1_767_225_600_000; // 2026-01-01 UTC（现实量级，避免减窗口后变负）
const DAY = 24 * 60 * 60 * 1000;

function proposal(overrides: Partial<FeedProposal> = {}): FeedProposal {
  return {
    id: "p1",
    taskId: "t1",
    kind: "new_doc",
    kindLabel: "新建文档",
    title: "提案标题",
    detail: "摘要",
    rationale: "理由",
    createdAt: NOW - 1000,
    lowRisk: false,
    ...overrides,
  };
}

function task(overrides: Partial<FeedTask> = {}): FeedTask {
  return {
    id: "tk1",
    kind: "wiki_compile",
    goal: "整理主题",
    status: "done",
    finishedAt: NOW - 1000,
    error: null,
    pendingProposals: 0,
    ...overrides,
  };
}

function collab(overrides: Partial<FeedCollab> = {}): FeedCollab {
  return {
    id: "a1",
    type: "comment",
    text: "有人评论了你",
    documentId: "d1",
    createdAt: NOW - 1000,
    read: false,
    ...overrides,
  };
}

describe("未读数口径", () => {
  it("提案 + 新完成任务 + 未读协作 相加", () => {
    const feed = buildNotificationFeed({
      proposals: [proposal()],
      tasks: [task()],
      collabs: [collab()],
      tasksSeenAt: 0,
      now: NOW,
      inFlight: 0,
    });
    expect(feed.unreadCount).toBe(3);
  });

  it("已读协作不计未读", () => {
    const feed = buildNotificationFeed({
      proposals: [],
      tasks: [],
      collabs: [collab({ read: true }), collab({ id: "a2", read: false })],
      tasksSeenAt: 0,
      now: NOW,
      inFlight: 0,
    });
    expect(feed.unreadCount).toBe(1);
  });

  it("封顶 99", () => {
    const many = Array.from({ length: 120 }, (_, i) =>
      collab({ id: `a${i}`, read: false, createdAt: NOW - i }),
    );
    const feed = buildNotificationFeed({
      proposals: [],
      tasks: [],
      collabs: many,
      tasksSeenAt: 0,
      now: NOW,
      inFlight: 0,
    });
    expect(feed.unreadCount).toBe(NOTIFICATION_BADGE_CAP);
  });
});

describe("游标与回看窗口过滤", () => {
  it("finishedAt <= 游标的任务不出现、不计未读", () => {
    const feed = buildNotificationFeed({
      proposals: [],
      tasks: [task({ id: "old", finishedAt: NOW - 5000 }), task({ id: "new", finishedAt: NOW - 500 })],
      collabs: [],
      tasksSeenAt: NOW - 1000,
      now: NOW,
      inFlight: 0,
    });
    const ids = feed.items.map((i) => i.id);
    expect(ids).toContain("task:new");
    expect(ids).not.toContain("task:old");
    expect(feed.unreadCount).toBe(1);
  });

  it("超过 7 天回看窗口的完成不出现（即使游标为 0，防首次接入涌历史）", () => {
    const feed = buildNotificationFeed({
      proposals: [],
      tasks: [task({ id: "ancient", finishedAt: NOW - NOTIFICATION_TASK_WINDOW_MS - 1 })],
      collabs: [],
      tasksSeenAt: 0,
      now: NOW,
      inFlight: 0,
    });
    expect(feed.items).toHaveLength(0);
    expect(feed.unreadCount).toBe(0);
  });

  it("窗口边界内（恰好 7 天前）仍出现", () => {
    const feed = buildNotificationFeed({
      proposals: [],
      tasks: [task({ id: "edge", finishedAt: NOW - NOTIFICATION_TASK_WINDOW_MS })],
      collabs: [],
      tasksSeenAt: 0,
      now: NOW,
      inFlight: 0,
    });
    expect(feed.items.map((i) => i.id)).toContain("task:edge");
  });

  it("游标为 null（从未打开过）等价于 0：展示窗口内最近完成", () => {
    const feed = buildNotificationFeed({
      proposals: [],
      tasks: [
        task({ id: "recent", finishedAt: NOW - DAY }),
        task({ id: "ancient", finishedAt: NOW - 20 * DAY }),
      ],
      collabs: [],
      tasksSeenAt: null,
      now: NOW,
      inFlight: 0,
    });
    const ids = feed.items.map((i) => i.id);
    expect(ids).toContain("task:recent");
    expect(ids).not.toContain("task:ancient");
  });
});

describe("分段与排序", () => {
  it("待处理 = 提案 + 失败任务；最近动态 = 完成任务 + 协作", () => {
    const feed = buildNotificationFeed({
      proposals: [proposal({ id: "p1" })],
      tasks: [
        task({ id: "failed", status: "failed", error: "boom" }),
        task({ id: "done", status: "done" }),
      ],
      collabs: [collab({ id: "c1" })],
      tasksSeenAt: 0,
      now: NOW,
      inFlight: 0,
    });
    const actionable = feed.items.filter(isActionable).map((i) => i.id).sort();
    const info = feed.items.filter(isInformational).map((i) => i.id).sort();
    expect(actionable).toEqual(["proposal:p1", "task:failed"].sort());
    expect(info).toEqual(["collab:c1", "task:done"].sort());
  });

  it("整体按 createdAt 倒序", () => {
    const feed = buildNotificationFeed({
      proposals: [proposal({ id: "p", createdAt: NOW - 3000 })],
      tasks: [task({ id: "t", finishedAt: NOW - 1000 })],
      collabs: [collab({ id: "c", createdAt: NOW - 2000 })],
      tasksSeenAt: 0,
      now: NOW,
      inFlight: 0,
    });
    // createdAt 越大越靠前：t(1000) > c(2000)? 注意 NOW-1000 > NOW-2000 > NOW-3000
    expect(feed.items.map((i) => i.id)).toEqual(["task:t", "collab:c", "proposal:p"]);
  });

  it("inFlight 透传", () => {
    const feed = buildNotificationFeed({
      proposals: [],
      tasks: [],
      collabs: [],
      tasksSeenAt: 0,
      now: NOW,
      inFlight: 3,
    });
    expect(feed.inFlight).toBe(3);
  });
});

describe("文案与空态", () => {
  it("失败任务 detail 带错误；完成且有待签收提案时 detail 提示", () => {
    const feed = buildNotificationFeed({
      proposals: [],
      tasks: [
        task({ id: "f", status: "failed", error: "预算耗尽" }),
        task({ id: "d", status: "done", pendingProposals: 2 }),
        task({ id: "d2", status: "done", pendingProposals: 0 }),
      ],
      collabs: [],
      tasksSeenAt: 0,
      now: NOW,
      inFlight: 0,
    });
    const findTask = (id: string) => {
      const item = feed.items.find((i) => i.id === id);
      if (!item || item.type !== "task") throw new Error(`不是任务项: ${id}`);
      return item;
    };
    expect(findTask("task:f").detail).toContain("预算耗尽");
    expect(findTask("task:d").detail).toContain("2 条提案待签收");
    expect(findTask("task:d2").detail).toBe("已完成");
  });

  it("空态：全空时 items 为空、未读为 0", () => {
    const feed = buildNotificationFeed({
      proposals: [],
      tasks: [],
      collabs: [],
      tasksSeenAt: 0,
      now: NOW,
      inFlight: 0,
    });
    expect(feed.items).toHaveLength(0);
    expect(feed.unreadCount).toBe(0);
  });

  it("每个 item 都带 timeLabel（非空）", () => {
    const feed = buildNotificationFeed({
      proposals: [proposal()],
      tasks: [task()],
      collabs: [collab()],
      tasksSeenAt: 0,
      now: NOW,
      inFlight: 0,
    });
    for (const item of feed.items) {
      expect(item.timeLabel.length).toBeGreaterThan(0);
    }
  });
});
