/**
 * 按类型分组的契约测试（全部文档页裸库默认骨架）。
 *
 *   npx vitest run verify/doc-group-kind.test.ts
 *
 * 锁三件事：组序固定（编译知识在前、未分类兜底）、空组不出现、
 * 简报判定走 taxonomy 的标题/标签兜底（历史数据 docKind 被改写也能归位）。
 */
import { describe, expect, it } from "vitest";

import { groupDocsByKind } from "../src/lib/documents/group-kind";
import { DOC_KIND_LABELS, DOC_KINDS } from "../src/lib/documents/taxonomy";

const doc = (docKind: string, title = "t", tags: string[] = []) => ({
  docKind,
  title,
  tags,
});

describe("groupDocsByKind", () => {
  it("组序固定：主题页 → 索引页 → 简报 → 语义五类 → 未分类，空组不出现", () => {
    const groups = groupDocsByKind([
      doc(""),
      doc("note"),
      doc("synthesis"),
      doc("brief"),
      doc("index"),
      doc("analysis"),
    ]);
    expect(groups.map((g) => g.key)).toEqual([
      "synthesis",
      "index",
      "brief",
      "analysis",
      "note",
      "",
    ]);
    expect(groups.map((g) => g.label)).toEqual([
      "主题页",
      "索引页",
      "简报",
      "分析",
      "随手记",
      "未分类",
    ]);
  });

  it("组内保持传入顺序，不丢文档", () => {
    const groups = groupDocsByKind([doc("note", "a"), doc("note", "b"), doc("plan", "c")]);
    expect(groups.find((g) => g.key === "note")!.docs.map((d) => d.title)).toEqual(["a", "b"]);
    expect(groups.reduce((sum, g) => sum + g.docs.length, 0)).toBe(3);
  });

  it("简报兜底：docKind 被改写成 note，但标题前缀 / 约定标签仍归简报组", () => {
    const groups = groupDocsByKind([
      doc("note", "今日上下文 2026-12-17"),
      doc("note", "普通笔记", ["简报"]),
      doc("note", "真笔记"),
    ]);
    expect(groups.find((g) => g.key === "brief")!.docs).toHaveLength(2);
    expect(groups.find((g) => g.key === "note")!.docs).toHaveLength(1);
  });

  it("未知类型值归未分类，不抛错", () => {
    const groups = groupDocsByKind([doc("外星类型")]);
    expect(groups.map((g) => g.key)).toEqual([""]);
  });

  it("空输入返回空数组", () => {
    expect(groupDocsByKind([])).toEqual([]);
  });
});

describe("DOC_KIND_LABELS 穷尽映射", () => {
  it("每个合法类型 + 未分类都有文案（新增类型必须补文案）", () => {
    for (const kind of [...DOC_KINDS, ""] as const) {
      expect(DOC_KIND_LABELS[kind]).toBeTruthy();
    }
    expect(Object.keys(DOC_KIND_LABELS)).toHaveLength(DOC_KINDS.length + 1);
  });
});