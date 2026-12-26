import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  isMergedDoc,
  isPublishedDoc,
  mergedDocWhere,
  publishedDocWhere,
} from "../src/lib/documents/taxonomy";
import {
  buildMergePreview,
  MERGE_RESULT_NOTE,
  MERGE_SNAPSHOT_NOTE,
  MERGE_UNDO_NOTE,
  mergeTopicContent,
  parseTopicSections,
  pickCanonicalTopic,
  TOPIC_SECTION_ORDER,
} from "../src/lib/wiki/merge-topics";
import { TOPIC_GOLDEN_MERGES } from "./fixtures/topic-golden";

/**
 * 主题页合并器守卫（`主题页重复编译防护与合并方案` §4.5，P1）。
 *
 * 只测纯函数（四节合并 / 选 canonical / 预览）与分类谓词；
 * DB 事务（来源并集、索引节点、版本、unmerge）靠 `scripts/` 下的真实库冒烟。
 */

const MERGED_AT = "2026-12-25";

function countOccurrences(text: string, needle: string): number {
  if (!needle) return 0;
  return text.split(needle).length - 1;
}

describe("四节解析", () => {
  it("拆分导语、四节与其它小节（保序）", () => {
    const parsed = parseTopicSections(
      ["# 标题", "", "导语一句", "", "## 结论", "", "A", "", "## 背景", "", "B", "", "## 相关主题", "- [[x]]"].join(
        "\n",
      ),
    );
    expect(parsed.lead).toBe("# 标题\n\n导语一句");
    expect(parsed.sections.结论.trim()).toBe("A");
    expect(parsed.sections.相关主题.trim()).toBe("- [[x]]");
    expect(parsed.sections.依据).toBe("");
    expect(parsed.extra.map((item) => ({ heading: item.heading, body: item.body.trim() }))).toEqual([
      { heading: "背景", body: "B" },
    ]);
  });

  it("四节名单是固定顺序（与 lint 的 TOPIC_PAGE_SECTIONS 同源）", () => {
    expect([...TOPIC_SECTION_ORDER]).toEqual(["结论", "依据", "待确认", "相关主题"]);
  });
});

describe("四节合并（黄金用例）", () => {
  for (const golden of TOPIC_GOLDEN_MERGES) {
    it(`${golden.id} ${golden.name}：${golden.note}`, () => {
      const result = mergeTopicContent({
        canonicalContent: golden.canonical,
        mergedContent: golden.merged,
        mergedTitle: golden.mergedTitle,
        mergedAt: MERGED_AT,
      });
      for (const snippet of golden.expect.includes) {
        expect(result.content, `缺少片段：${snippet}`).toContain(snippet);
      }
      for (const snippet of golden.expect.once) {
        expect(countOccurrences(result.content, snippet), `应只出现一次：${snippet}`).toBe(1);
      }
      for (const snippet of golden.expect.excludes ?? []) {
        expect(result.content).not.toContain(snippet);
      }
      if (golden.expect.conflicts !== undefined) {
        expect(result.conflicts).toBe(golden.expect.conflicts);
      }
      if (golden.expect.minAppended !== undefined) {
        expect(result.appended).toBeGreaterThanOrEqual(golden.expect.minAppended);
      }
      // 不重复二级标题（否则 page_schema 体检直接报错）。
      for (const name of TOPIC_SECTION_ORDER) {
        expect(countOccurrences(result.content, `## ${name}`)).toBeLessThanOrEqual(1);
      }
    });
  }

  it("相同正文合并后只保留一份（幂等方向）", () => {
    const body = ["## 结论", "", "结论 A", "", "## 依据", "", "- 依据 A"].join("\n");
    const result = mergeTopicContent({
      canonicalContent: body,
      mergedContent: body,
      mergedTitle: "同页",
      mergedAt: MERGED_AT,
    });
    expect(result.appended).toBe(0);
    expect(countOccurrences(result.content, "结论 A")).toBe(1);
  });
});

describe("选 canonical", () => {
  const a = { id: "doc_a", title: "A", sources: ["1", "2", "3"], createdAt: 100 };
  const b = { id: "doc_b", title: "B", sources: ["1", "2"], createdAt: 50 };

  it("人工指定优先于其它规则", () => {
    const choice = pickCanonicalTopic(a, b, "doc_b");
    expect(choice.canonical.id).toBe("doc_b");
    expect(choice.redirect.id).toBe("doc_a");
    expect(choice.reason).toBe("preferred");
  });

  it("来源更多者胜，其次创建更早，最后 id 字典序", () => {
    expect(pickCanonicalTopic(a, b).canonical.id).toBe("doc_a");
    expect(pickCanonicalTopic({ ...a, sources: [] }, b).canonical.id).toBe("doc_b");
    expect(
      pickCanonicalTopic({ ...a, sources: [], createdAt: 1 }, { ...b, sources: [], createdAt: 2 })
        .canonical.id,
    ).toBe("doc_a");
    expect(
      pickCanonicalTopic({ ...a, sources: [], createdAt: 1 }, { ...b, sources: [], createdAt: 1 })
        .canonical.id,
    ).toBe("doc_a");
  });
});

describe("合并预览", () => {
  it("按指定方向给出来源并集与缺失小节", () => {
    const preview = buildMergePreview({
      a: {
        id: "doc_a",
        title: "体检报告",
        content: ["## 结论", "", "A", "", "## 依据", "", "- x"].join("\n"),
        sources: ["d1", "d2", "d3"],
        createdAt: 1,
      },
      b: {
        id: "doc_b",
        title: "孤立文档",
        content: ["## 结论", "", "A", "", "## 待确认", "", "?"].join("\n"),
        sources: ["d1", "d2", "d3"],
        createdAt: 2,
      },
      preferredId: "doc_a",
    });
    expect(preview.canonical.id).toBe("doc_a");
    expect(preview.redirect.id).toBe("doc_b");
    expect(preview.sourceUnion).toBe(3);
    expect(preview.sharedSources).toBe(3);
    expect(preview.newSources).toBe(0);
    expect(preview.newSections).toEqual(["待确认"]);
  });
});

describe("分类谓词：被并页对列表 / 检索不可见", () => {
  it("isMergedDoc / isPublishedDoc / SQL 谓词同一口径", () => {
    expect(isMergedDoc({ mergedIntoDocId: "doc_x" })).toBe(true);
    expect(isMergedDoc({ mergedIntoDocId: null })).toBe(false);
    expect(isMergedDoc({})).toBe(false);
    expect(isPublishedDoc({ inbox: false, mergedIntoDocId: "doc_x" })).toBe(false);
    expect(isPublishedDoc({ inbox: false })).toBe(true);
    expect(publishedDocWhere()).toMatchObject({ inbox: false, mergedIntoDocId: null });
    expect(mergedDocWhere()).toEqual({ mergedIntoDocId: null });
  });
});

describe("架构守卫：合并口径与版本备注常量单一来源", () => {
  const ROOT = join(import.meta.dirname, "..");

  it("版本备注常量只在 merge-topics 定义（unmerge 靠它定位恢复点）", () => {
    expect(MERGE_SNAPSHOT_NOTE).toBe("合并前快照");
    expect(MERGE_RESULT_NOTE).toBe("合并主题页");
    expect(MERGE_UNDO_NOTE).toBe("撤销合并");
    const src = readFileSync(join(ROOT, "src", "lib", "wiki", "merge-topics.ts"), "utf8");
    expect(src).toContain("export const MERGE_SNAPSHOT_NOTE");
  });

  it("taxonomy 是 mergedDocWhere 的唯一出处，调用点不得自写 mergedIntoDocId 字面量", () => {
    const files = [
      "src/lib/documents/list.ts",
      "src/lib/wiki/load.ts",
      "src/lib/wiki/auto-merge.ts",
      "src/lib/wiki/topic-guard.ts",
      "src/lib/wiki/upsert.ts",
      "src/lib/wiki/sources.ts",
      "src/lib/wiki/membership.ts",
      "src/lib/wiki/index-navigation.ts",
      "src/lib/wiki/load-index-tree.ts",
      "src/lib/agent/precompute.ts",
      "src/lib/agent/signals.ts",
    ];
    for (const relative of files) {
      const src = readFileSync(join(ROOT, relative), "utf8");
      expect(src.includes("mergedIntoDocId: null"), `${relative} 应改用 mergedDocWhere()`).toBe(
        false,
      );
    }
  });
});
