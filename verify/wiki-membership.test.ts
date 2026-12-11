/**
 * L0 归属判定（主题页编译一致性方案 B5）的纯逻辑回归。
 *
 *   npx vitest run verify/wiki-membership.test.ts
 *
 * 锁定四档结论与标签比较：判定只读输入、不写库；DB 取数在
 * `evaluateDocMembership` 里，由冒烟脚本覆盖。
 */
import { describe, expect, it } from "vitest";

import {
  MEMBERSHIP_CLUSTER_MIN,
  decideMembership,
  tagsDiffer,
  type MembershipTopicRef,
} from "../src/lib/wiki/membership";

function topic(
  partial: Partial<MembershipTopicRef> & Pick<MembershipTopicRef, "id" | "title" | "tags">,
): MembershipTopicRef {
  return { sourceIds: [], pinned: false, updatedAt: 0, ...partial };
}

describe("decideMembership", () => {
  it("唯一交集最多的主题页 → 建议并入（只提示，不写来源）", () => {
    const decision = decideMembership({
      docId: "doc_new",
      docTags: ["前端", "cors"],
      topics: [
        topic({ id: "s1", title: "前端", tags: ["前端"] }),
        topic({ id: "s2", title: "安全", tags: ["安全"] }),
      ],
      clusterSizes: { 前端: 5, cors: 1 },
    });
    expect(decision).toEqual({
      action: "merge-suggested",
      topicId: "s1",
      topicTitle: "前端",
      tag: "前端",
      shared: 1,
    });
  });

  it("已被主题页声明为来源 → 无需动作（不重复提示并入）", () => {
    const decision = decideMembership({
      docId: "doc_new",
      docTags: ["前端"],
      topics: [topic({ id: "s1", title: "前端", tags: ["前端"], sourceIds: ["doc_new"] })],
      clusterSizes: { 前端: 5 },
    });
    expect(decision).toEqual({
      action: "already-covered",
      topicId: "s1",
      topicTitle: "前端",
    });
  });

  it("多个主题并列最多交集 → 交给批量编译判断，不瞎猜", () => {
    const decision = decideMembership({
      docId: "doc_new",
      docTags: ["前端"],
      topics: [
        topic({ id: "s2", title: "B", tags: ["前端"] }),
        topic({ id: "s1", title: "A", tags: ["前端"] }),
      ],
      clusterSizes: {},
    });
    expect(decision).toEqual({ action: "ambiguous", topicIds: ["s1", "s2"], tag: "前端" });
  });

  it("没有主题页命中、同标签正式文档达门槛 → 待编译簇", () => {
    const decision = decideMembership({
      docId: "doc_new",
      docTags: ["前端", "小标签"],
      topics: [],
      clusterSizes: { 前端: MEMBERSHIP_CLUSTER_MIN, 小标签: 1 },
    });
    expect(decision).toEqual({
      action: "pending-cluster",
      tag: "前端",
      clusterSize: MEMBERSHIP_CLUSTER_MIN,
    });
  });

  it("都不命中且簇不足门槛 → 待归档（未归档）", () => {
    const decision = decideMembership({
      docId: "doc_new",
      docTags: ["杂项"],
      topics: [],
      clusterSizes: { 杂项: 2 },
    });
    expect(decision).toEqual({ action: "unfiled", tag: "杂项", clusterSize: 2 });
  });

  it("标签先归一：大小写不同也能命中主题页", () => {
    const decision = decideMembership({
      docId: "doc_new",
      docTags: [" 前端 "],
      topics: [topic({ id: "s1", title: "前端", tags: ["前端"] })],
      clusterSizes: {},
    });
    expect(decision.action).toBe("merge-suggested");
  });

  it("没有标签的文档 → 待归档且 tag 为 null", () => {
    const decision = decideMembership({
      docId: "doc_new",
      docTags: [],
      topics: [],
      clusterSizes: {},
    });
    expect(decision).toEqual({ action: "unfiled", tag: null, clusterSize: 0 });
  });
});

describe("tagsDiffer", () => {
  it("顺序不同 / 重复不影响判定，真实增删才算变", () => {
    expect(tagsDiffer('["前端","CSS"]', ["css", "前端"])).toBe(false);
    expect(tagsDiffer('["前端"]', ["前端", "css"])).toBe(true);
    expect(tagsDiffer('["前端","css"]', ["前端"])).toBe(true);
    expect(tagsDiffer('["前端"]', ["前端", "前端"])).toBe(false);
  });

  it("坏数据按「变了」处理，触发一次判定而不是静默跳过", () => {
    expect(tagsDiffer("not-json", ["前端"])).toBe(true);
    expect(tagsDiffer('{"a":1}', ["前端"])).toBe(true);
  });
});
