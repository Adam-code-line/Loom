/**
 * 整会话定稿合并的契约测试（主流程审查 M4）。
 *
 *   npx vitest run verify/doc-compose-merge.test.ts
 *
 * 纯函数直测（verify 不碰库）：先存单条再整会话定稿 → 时间序重排；
 * 重复点击幂等；正文被人工编辑 / 消息被删 / 块数与已收录条数不符 → 降级追加
 * 且现有正文一字不动。另含接线静态守卫（路由消费 + 事件登记）。
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  conversationSection,
  mergeConversationSections,
} from "../src/lib/documents/compose";

const MESSAGES = [
  { id: "m1", role: "user" as const, content: "第一个问题" },
  { id: "m2", role: "assistant" as const, content: "第一个回答" },
  { id: "m3", role: "user" as const, content: "第二个问题" },
  { id: "m4", role: "assistant" as const, content: "第二个回答" },
  { id: "m5", role: "user" as const, content: "第三个问题" },
];

function sectionOf(id: string): string {
  const message = MESSAGES.find((item) => item.id === id)!;
  return conversationSection(message.role, message.content)!;
}

function orderOf(content: string, needles: readonly string[]): number[] {
  return needles.map((needle) => content.indexOf(needle));
}

describe("mergeConversationSections：时间序重排（M4）", () => {
  it("先存第 5 条（单条定稿原样形态）再整会话 → 顺序 1..5", () => {
    const existing = {
      content: sectionOf("m5").replace(/^> /, ""), // 单条定稿对用户消息不包引用块
      sourceMessageIds: ["m5"],
    };
    const merged = mergeConversationSections(existing, MESSAGES);
    expect(merged.appended).toBe(true);
    expect(merged.fallback).toBeUndefined();
    expect(merged.sourceMessageIds).toEqual(["m1", "m2", "m3", "m4", "m5"]);
    const order = orderOf(merged.content, [
      "第一个问题",
      "第一个回答",
      "第二个问题",
      "第二个回答",
      "第三个问题",
    ]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(merged.content.endsWith("第三个问题")).toBe(true);
  });

  it("先存的单条回答带提问引用块（默认形态）也能逐字认出并重排", () => {
    const singleAnswer = `> 第二个问题\n\n第二个回答`; // composeDraft(includePrompt) 的产物
    const existing = { content: singleAnswer, sourceMessageIds: ["m4"] };
    const merged = mergeConversationSections(existing, MESSAGES);
    expect(merged.fallback).toBeUndefined();
    expect(merged.sourceMessageIds).toEqual(["m1", "m2", "m3", "m4", "m5"]);
    expect(merged.content.includes(singleAnswer)).toBe(true);
    const order = orderOf(merged.content, ["第一个回答", "第二个回答", "第三个问题"]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("连点两次幂等：第二次 appended=false 且正文不动", () => {
    const first = mergeConversationSections(
      { content: sectionOf("m5").replace(/^> /, ""), sourceMessageIds: ["m5"] },
      MESSAGES,
    );
    const second = mergeConversationSections(first, MESSAGES);
    expect(second.appended).toBe(false);
    expect(second.fallback).toBeUndefined();
    expect(second.content).toBe(first.content);
    expect(second.sourceMessageIds).toEqual(first.sourceMessageIds);
  });

  it("已收录的是时间序前缀 → 快路径直接追加（增量补全的常见情况）", () => {
    const existing = {
      content: `${sectionOf("m1")}\n\n---\n\n${sectionOf("m2")}`,
      sourceMessageIds: ["m1", "m2"],
    };
    const merged = mergeConversationSections(existing, MESSAGES);
    expect(merged.appended).toBe(true);
    expect(merged.fallback).toBeUndefined();
    expect(merged.content.startsWith(existing.content)).toBe(true);
    expect(merged.sourceMessageIds).toEqual(["m1", "m2", "m3", "m4", "m5"]);
  });
});

describe("mergeConversationSections：降级路径（保留正文、明确原因）", () => {
  it("正文被人工编辑过 → section_mismatch，回退追加且不冲掉人工内容", () => {
    const edited = `${sectionOf("m2")}\n\n人工补充一句`;
    const merged = mergeConversationSections(
      { content: edited, sourceMessageIds: ["m2"] },
      MESSAGES,
    );
    expect(merged.appended).toBe(true);
    expect(merged.fallback).toBe("section_mismatch");
    expect(merged.content.startsWith(edited)).toBe(true);
    expect(merged.content.includes("人工补充一句")).toBe(true);
    // 新消息追加在末尾（降级不重排）：人工补充仍在第一个新消息之前。
    expect(merged.content.indexOf("人工补充一句")).toBeLessThan(
      merged.content.indexOf("第一个问题"),
    );
  });

  it("已收录消息被删（库里段落对不上任何现消息）→ missing_message", () => {
    const existing = {
      content: sectionOf("m3"),
      sourceMessageIds: ["m3"],
    };
    const remaining = MESSAGES.filter((message) => message.id !== "m3");
    const merged = mergeConversationSections(existing, remaining);
    expect(merged.appended).toBe(true);
    expect(merged.fallback).toBe("missing_message");
    expect(merged.content.startsWith(existing.content)).toBe(true);
    expect(merged.sourceMessageIds).toEqual(["m3", "m1", "m2", "m4", "m5"]);
  });

  it("人工编辑里出现分隔线（块数与已收录条数不符）→ count_mismatch", () => {
    const edited = `${sectionOf("m2")}\n\n---\n\n人工另一段`;
    const merged = mergeConversationSections(
      { content: edited, sourceMessageIds: ["m2"] },
      MESSAGES,
    );
    expect(merged.appended).toBe(true);
    expect(merged.fallback).toBe("count_mismatch");
    expect(merged.content.startsWith(edited)).toBe(true);
  });
});

describe("接线守卫：路由消费与事件登记", () => {
  it("整会话定稿路由走 mergeConversationSections，降级打 doc.merge.reorder_fallback", () => {
    const route = readFileSync("src/app/api/documents/route.ts", "utf8");
    expect(route.includes("mergeConversationSections(")).toBe(true);
    expect(route.includes('logEvent("doc.merge.reorder_fallback"')).toBe(true);
    expect(route.includes("merged.fallback")).toBe(true);
  });

  it("事件名登记在可观测性唯一来源里", () => {
    const observability = readFileSync("src/lib/observability.ts", "utf8");
    expect(observability.includes('"doc.merge.reorder_fallback"')).toBe(true);
  });
});
