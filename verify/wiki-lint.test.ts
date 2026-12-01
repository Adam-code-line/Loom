/**
 * 文档体检（智库实施方案 P2）的回归：纯函数直测，不连库。
 *
 *   npx vitest run verify/wiki-lint.test.ts
 *
 * 覆盖：
 *   1. 孤儿四条判据各自成立、占一不报 / 占二才报
 *   2. 语义缺失：failed / 哈希过期 / 从未生成；草稿跳过
 *   3. 引用失效：存在/缺失混合、顺序保持
 *   4. lintWiki 汇总：三张清单一次算完、checked 计数
 */
import { describe, expect, it } from "vitest";

import { contentHash } from "../src/lib/wiki/content-hash";
import {
  ORPHAN_MIN_REASONS,
  danglingSourceIds,
  lintWiki,
  orphanReasons,
  semanticReasons,
} from "../src/lib/wiki/lint";
import type { LintDocInput } from "../src/lib/wiki/lint";

/** 健康基线：有标签、有分类、有溯源、已共享、语义新鲜。 */
function healthy(partial: Partial<LintDocInput> = {}): LintDocInput {
  const content = partial.content ?? "# 定价策略\n\n结论先行的一段整理。";
  return {
    id: "doc_1",
    title: "定价策略",
    ownerId: "user_1",
    inbox: false,
    docKind: "synthesis",
    tags: ["定价"],
    sourceConversationId: "conv_1",
    sourceMessageIds: ["msg_1"],
    shared: true,
    semanticsStatus: "ok",
    semanticsHash: contentHash(content),
    content,
    sourceDocIds: [],
    ...partial,
  };
}

describe("孤儿判据（四条占二）", () => {
  it("健康文档零原因", () => {
    expect(orphanReasons(healthy())).toEqual([]);
  });

  it("四条各自能被触发", () => {
    expect(orphanReasons(healthy({ tags: [] }))).toEqual(["无标签"]);
    expect(orphanReasons(healthy({ docKind: "" }))).toEqual(["未分类"]);
    expect(orphanReasons(healthy({ sourceConversationId: null, sourceMessageIds: [] }))).toEqual([
      "无溯源",
    ]);
    expect(orphanReasons(healthy({ shared: false }))).toEqual(["无共享"]);
  });

  it("占一不报，占二报（阈值导出为契约）", () => {
    const one = healthy({ tags: [] });
    expect(orphanReasons(one)).toHaveLength(1);
    expect(orphanReasons(one).length >= ORPHAN_MIN_REASONS).toBe(false);

    const two = healthy({ tags: [], shared: false });
    expect(orphanReasons(two)).toEqual(["无标签", "无共享"]);
    expect(orphanReasons(two).length >= ORPHAN_MIN_REASONS).toBe(true);
  });
});

describe("语义缺失判据", () => {
  it("failed 报失败", () => {
    expect(semanticReasons(healthy({ semanticsStatus: "failed" }))).toContain("语义生成失败");
  });

  it("内容已改（哈希不一致）报过期", () => {
    const doc = healthy();
    const stale = healthy({ content: doc.content + "\n\n新加的一段。", semanticsHash: doc.semanticsHash });
    expect(semanticReasons(stale)).toEqual(["AI 语义过期（内容已改，建议重新生成）"]);
  });

  it("从未生成（无哈希）报尚未生成", () => {
    expect(semanticReasons(healthy({ semanticsHash: "" }))).toEqual(["语义字段尚未生成"]);
  });

  it("草稿跳过：inbox 不查语义（本来就不排程）", () => {
    expect(semanticReasons(healthy({ inbox: true, semanticsStatus: "failed", semanticsHash: "" }))).toEqual([]);
  });
});

describe("引用失效判据", () => {
  const input = healthy({ sourceDocIds: ["doc_a", "doc_b", "doc_c"] });
  const existing = new Set(["doc_a", "doc_c", "doc_x"]);

  it("只报不存在的，顺序保持落库顺序", () => {
    expect(danglingSourceIds(input, existing)).toEqual(["doc_b"]);
  });

  it("全存在时空数组；空引用不误报", () => {
    expect(danglingSourceIds(input, new Set(["doc_a", "doc_b", "doc_c"]))).toEqual([]);
    expect(danglingSourceIds(healthy(), existing)).toEqual([]);
  });
});

describe("lintWiki 汇总", () => {
  it("三张清单一次算完，checked 计数正确", () => {
    const existing = new Set(["doc_a"]);
    const report = lintWiki(
      [
        healthy({ id: "doc_1", content: "正文一" }),
        healthy({ id: "doc_2", tags: [], shared: false, content: "正文二" }),
        healthy({ id: "doc_3", semanticsStatus: "failed", content: "正文三" }),
        healthy({ id: "doc_4", sourceDocIds: ["doc_a", "doc_gone"], content: "正文四" }),
      ],
      existing,
    );
    expect(report.checked).toBe(4);
    expect(report.issues.map((i) => i.kind)).toEqual([
      "orphan", // doc_2
      "semantic", // doc_3
      "dangling_source", // doc_4
    ]);
    expect(report.issues[2].missingDocIds).toEqual(["doc_gone"]);
  });

  it("同一文档可同时中多条（孤儿 + 引用失效并存）", () => {
    const report = lintWiki(
      [healthy({ id: "doc_1", tags: [], shared: false, sourceDocIds: ["doc_gone"] })],
      new Set<string>(),
    );
    expect(report.issues.map((i) => i.kind)).toEqual(["orphan", "dangling_source"]);
  });
});
