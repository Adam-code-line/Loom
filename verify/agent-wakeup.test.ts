/**
 * worker 唤醒闩锁（B7）的纯逻辑回归：不需要数据库，跨进程部分走 LISTEN/NOTIFY，
 * 连接失败自动降级为轮询。
 *
 *   npx vitest run verify/agent-wakeup.test.ts
 */
import { afterEach, describe, expect, it } from "vitest";

import { notifyLocalWork, waitForWork } from "../src/lib/agent/wakeup";

afterEach(async () => {
  // 清掉可能残留的 pending，避免用例之间互相影响。
  await waitForWork(1);
});

describe("waitForWork", () => {
  it("先来的通知会让下一次等待立即返回（不会丢事件）", async () => {
    notifyLocalWork();
    await expect(waitForWork(60_000)).resolves.toBe(true);
  });

  it("等待期间的通知会唤醒并返回 true", async () => {
    const waiting = waitForWork(60_000);
    notifyLocalWork();
    await expect(waiting).resolves.toBe(true);
  });

  it("没有通知时按超时返回 false（退避就靠它）", async () => {
    await expect(waitForWork(20)).resolves.toBe(false);
  });
});
