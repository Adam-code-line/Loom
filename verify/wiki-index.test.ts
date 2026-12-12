/**
 * 索引页生成与写入决策（Wiki 能力补强 P1-1）回归：纯函数直测，不连库。
 *
 *   npx vitest run verify/wiki-index.test.ts
 *
 * 覆盖：
 *   1. 分类 → [[主题页]] 的目录结构、哈希稳定（幂等前提）
 *   2. 空主题集合不造页
 *   3. 标题里的链接破坏字符被替换
 *   4. 写入决策：新建 / 更新 / 不变 / 人改冻结 / force 恢复
 */
import { describe, expect, it } from "vitest";

import { contentHash } from "../src/lib/wiki/content-hash";
import { decideIndexWrite } from "../src/lib/wiki/ensure-index";
import { buildIndexPage, INDEX_PAGE_TITLE, type IndexPageInput } from "../src/lib/wiki/index-page";
import type { TopicCard } from "../src/lib/wiki/topics";

function topic(partial: Partial<TopicCard> & Pick<TopicCard, "id" | "title">): TopicCard {
  return {
    lead: "一句话导语",
    status: "ok",
    sourceDocIds: ["doc_1"],
    sourceCount: 1,
    pendingMergeDocs: [],
    pendingMergeCount: 0,
    categoryKey: "uncategorized",
    categoryName: "未分类",
    pinned: false,
    relatedTopicIds: [],
    updatedAt: Date.UTC(2026, 11, 9),
    tags: [],
    ...partial,
  };
}

function input(topics: TopicCard[]): IndexPageInput {
  return {
    topics,
    categories: [
      { key: "folder:product", name: "产品", topicIds: topics.filter((t) => t.categoryKey === "folder:product").map((t) => t.id), docCount: 2 },
      { key: "uncategorized", name: "未分类", topicIds: topics.filter((t) => t.categoryKey === "uncategorized").map((t) => t.id), docCount: 1 },
    ],
    stats: {
      topicCount: topics.length,
      draftCount: 0,
      coveredDocs: 4,
      pendingMergeDocs: 2,
      totalDocs: 6,
      pendingCount: 0,
      unfiledCount: 0,
      lastCompiledAt: Date.UTC(2026, 11, 8),
    },
  };
}

describe("buildIndexPage", () => {
  it("分类分组 + [[主题页]] + 导语 + 来源数 + 日期", () => {
    const page = buildIndexPage(
      input([
        topic({ id: "a", title: "定价策略", categoryKey: "folder:product", sourceCount: 3 }),
        topic({ id: "b", title: "渠道管理" }),
      ]),
    );
    expect(page.title).toBe(INDEX_PAGE_TITLE);
    expect(page.content).toContain("## 产品（1）");
    expect(page.content).toContain("## 未分类（1）");
    expect(page.content).toContain("- [[定价策略]] — 一句话导语（3 篇来源 · 更新于 2026-12-09）");
    expect(page.content).toContain(
      "共 2 个主题 · 来源记录 4 篇 · 覆盖 4 / 6 篇文档 · 最近编译 2026-12-08",
    );
    expect(page.topicIds).toEqual(["a", "b"]);
  });

  it("同一输入 → 同一哈希（重建幂等的前提）", () => {
    const topics = [topic({ id: "a", title: "乙" }), topic({ id: "b", title: "甲" })];
    const first = buildIndexPage(input(topics));
    const second = buildIndexPage(input([...topics].reverse()));
    expect(first.hash).toBe(second.hash);
    expect(first.content).toBe(second.content);
  });

  it("空主题集合：不生成目录，只给空态提示", () => {
    const page = buildIndexPage(input([]));
    expect(page.content).toContain("还没有主题页");
    expect(page.topicIds).toEqual([]);
  });

  it("标题里的 [ ] | # 被替换，不破坏双链", () => {
    const page = buildIndexPage(input([topic({ id: "a", title: "A|B#C[D]" })]));
    expect(page.content).toContain("[[A｜B＃C［D］]]");
  });
});

describe("decideIndexWrite", () => {
  const pageHash = contentHash("自动生成的内容\n");

  it("不存在 → 新建", () => {
    expect(decideIndexWrite(null, pageHash)).toBe("created");
  });

  it("哈希一致 → 不变（幂等）", () => {
    expect(decideIndexWrite({ content: "自动生成的内容\n", derivedHash: pageHash }, pageHash)).toBe("unchanged");
  });

  it("生成记录之后内容被改 → 冻结", () => {
    const edited = { content: "自动生成的内容\n我加了一行", derivedHash: pageHash };
    expect(decideIndexWrite(edited, pageHash)).toBe("frozen");
    expect(decideIndexWrite(edited, pageHash, { force: true })).not.toBe("frozen");
  });

  it("旧页/人工页（无 derivedHash 但有正文）→ 冻结；空正文可被接管", () => {
    expect(decideIndexWrite({ content: "人工写的目录", derivedHash: "" }, pageHash)).toBe("frozen");
    expect(decideIndexWrite({ content: "", derivedHash: "" }, pageHash)).toBe("updated");
  });
});
