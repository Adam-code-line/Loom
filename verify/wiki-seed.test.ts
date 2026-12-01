/**
 * 智库可感知方案 阶段一的回归：种子模板与演示种子的纯逻辑。
 *
 *   npx vitest run verify/wiki-seed.test.ts
 *
 * 为什么锁这些：模板卡是"一句话建库"的唯一入口——prompt 里丢了 wiki_upsert
 * 这个词，模型可能走普通回答而不落库，入口就断了。种子页冒充真实数据
 * （少了示例标注）或解析不出块（表格/图表白写）同理都是感知层的静默失效。
 */
import { describe, expect, it } from "vitest";

import { parseBlocks } from "../src/lib/chat/blocks-parser";
import {
  WIKI_SEED_PROMPTS,
  formatWikiStatus,
} from "../src/lib/wiki/seed-prompts";
import type { WikiStats } from "../src/lib/wiki/seed-prompts";
import { SEED_PAGES, findSeedPage } from "../src/lib/wiki/seed-pages";

describe("预设指令模板（一键建库入口）", () => {
  it("每个模板的 prompt 都显式点名 wiki_upsert（不点名模型可能不落库）", () => {
    for (const seed of WIKI_SEED_PROMPTS) {
      expect(seed.prompt).toContain("wiki_upsert");
    }
  });

  it("模板数量至少 2、标题与描述非空", () => {
    expect(WIKI_SEED_PROMPTS.length).toBeGreaterThanOrEqual(2);
    for (const seed of WIKI_SEED_PROMPTS) {
      expect(seed.title.trim()).not.toBe("");
      expect(seed.description.trim()).not.toBe("");
    }
  });
});

describe("状态行文案", () => {
  const stats = (partial: Partial<WikiStats>): WikiStats => ({
    synthesisCount: 0,
    indexCount: 0,
    docCount: 0,
    lastIngestAt: null,
    ...partial,
  });

  it("空库返回 null（让位给模板卡，不显示尴尬的 0）", () => {
    expect(formatWikiStatus(stats({}))).toBeNull();
  });

  it("有编译知识时优先展示主题页计数", () => {
    const text = formatWikiStatus(
      stats({ synthesisCount: 3, indexCount: 1, docCount: 10 }),
    )!;
    expect(text).toContain("4 篇主题页");
    expect(text).toContain("6 篇文档");
    expect(text).not.toContain("最近整理");
  });

  it("只有普通文档时不冒充主题页", () => {
    const text = formatWikiStatus(stats({ docCount: 5 }))!;
    expect(text).toContain("5 篇文档");
    expect(text).not.toContain("主题页");
  });

  it("最近整理时间转相对天数", () => {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    expect(formatWikiStatus(stats({ docCount: 1, synthesisCount: 1, lastIngestAt: yesterday }))!).toContain(
      "最近整理：昨天",
    );
  });
});

describe("演示种子页", () => {
  it("slug 可回查；每篇都以示例声明开头（不冒充用户数据）", () => {
    for (const page of SEED_PAGES) {
      expect(findSeedPage(page.slug)).toBe(page);
      expect(page.content.startsWith("> 示例主题页")).toBe(true);
    }
  });

  it("种子正文能解析出富渲染块，且没有坏围栏降级", () => {
    for (const page of SEED_PAGES) {
      const kinds = parseBlocks(page.content).map((b) => b.kind);
      expect(kinds).toContain("table");
      expect(kinds).not.toContain("degraded");
      // 示例要展示"数据可视"的样子：至少一篇带图表。
      if (page.slug === "effective-meetings") {
        expect(kinds).toContain("chart");
      }
    }
  });

  it("两篇种子正文各不相同（两篇一样的示例没有意义）", () => {
    expect(SEED_PAGES.length).toBeGreaterThanOrEqual(2);
    expect(new Set(SEED_PAGES.map((p) => p.slug)).size).toBe(SEED_PAGES.length);
  });
});
