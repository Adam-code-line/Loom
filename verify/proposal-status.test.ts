/**
 * 提案状态口径的契约测试（与 task-status.test.ts 同一套约定）。
 *
 *   npx vitest run verify/proposal-status.test.ts
 *
 * 两层：
 *   1. **穷尽**：每个 ProposalStatus 都有文案与分组，衍生集合（已决 / 失效）
 *      从元数据派生，不在各处手写 `["stale", "superseded"]`；
 *   2. **架构守卫**：任务详情页不再维护自己的状态文案表；除提案状态模块外，
 *      没有文件再复制「失效集合」字面量。
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  DECIDED_PROPOSAL_STATUSES,
  PROPOSAL_STATUS_META,
  STALE_PROPOSAL_STATUSES,
  isProposalStatus,
  proposalStatusMeta,
} from "../src/lib/agent/proposal-status";
import { PROPOSAL_STATUSES } from "../src/lib/agent/types";

describe("提案状态元数据穷尽", () => {
  it("每个 ProposalStatus 都有文案与分组", () => {
    expect(Object.keys(PROPOSAL_STATUS_META).sort()).toEqual([...PROPOSAL_STATUSES].sort());
    for (const status of PROPOSAL_STATUSES) {
      expect(PROPOSAL_STATUS_META[status].label.length).toBeGreaterThan(0);
      expect(PROPOSAL_STATUS_META[status].group.length).toBeGreaterThan(0);
    }
  });

  it("已决 = 已接受 + 已拒绝", () => {
    expect([...DECIDED_PROPOSAL_STATUSES].sort()).toEqual(
      ["accepted", "rejected"].sort(),
    );
  });

  it("失效可清理 = 已失效 + 已被取代", () => {
    expect([...STALE_PROPOSAL_STATUSES].sort()).toEqual(
      ["stale", "superseded"].sort(),
    );
  });

  it("衍生集合都是 PROPOSAL_STATUSES 的子集", () => {
    for (const status of DECIDED_PROPOSAL_STATUSES) expect(PROPOSAL_STATUSES).toContain(status);
    for (const status of STALE_PROPOSAL_STATUSES) expect(PROPOSAL_STATUSES).toContain(status);
  });

  it("未知历史状态集中降级为已处理，不当作待签收", () => {
    const meta = proposalStatusMeta("legacy_unknown");
    expect(meta.label).toBe("已处理");
    expect(meta.group).not.toBe("pending");
    expect(isProposalStatus("legacy_unknown")).toBe(false);
  });
});

describe("任务详情页守卫", () => {
  it("不再维护自己的任务 / 提案状态文案表", () => {
    const source = readFileSync("src/app/tasks/[id]/page.tsx", "utf8");
    expect(source).toContain("taskStatusMeta(");
    expect(source).toContain("proposalStatusMeta(");
    expect(source).not.toContain("const STATUS_LABELS");
    expect(source).not.toContain("const HISTORY_LABELS");
  });
});
