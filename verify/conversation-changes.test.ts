import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  APPLIED_DIFF_MAX_LINES,
  appliedDiffHasBody,
  appliedDiffRenamed,
  buildAppliedDiff,
  parseAppliedDiff,
} from "../src/lib/agent/change-diff";
import {
  CONTENT_CHANGE_PROPOSAL_KINDS,
  DOC_PROPOSAL_KINDS,
  isContentChangeProposalKind,
} from "../src/lib/agent/proposal-defs";

describe("改动快照纯逻辑", () => {
  it("正文有改动：记录增删计数与行级 diff", () => {
    const diff = buildAppliedDiff({
      titleFrom: "旧标题",
      titleTo: "旧标题",
      before: "第一段\n第二段",
      after: "第一段\n第二段改\n第三段",
    });
    expect(diff).not.toBeNull();
    expect(diff!.added).toBe(2);
    expect(diff!.removed).toBe(1);
    expect(diff!.truncated).toBe(false);
    expect(diff!.lines.some((line) => line.kind === "add")).toBe(true);
    expect(diff!.lines.some((line) => line.kind === "del")).toBe(true);
    expect(appliedDiffHasBody(diff)).toBe(true);
    expect(appliedDiffRenamed(diff)).toBe(false);
  });

  it("只改标题：不编造 diff 行，靠 titleFrom / titleTo 表达", () => {
    const diff = buildAppliedDiff({
      titleFrom: "旧标题",
      titleTo: "新标题",
      before: "同一段正文",
      after: "同一段正文",
    });
    expect(diff).not.toBeNull();
    expect(diff!.lines).toEqual([]);
    expect(diff!.added).toBe(0);
    expect(diff!.removed).toBe(0);
    expect(appliedDiffHasBody(diff)).toBe(false);
    expect(appliedDiffRenamed(diff)).toBe(true);
  });

  it("标题与正文都没变：返回 null（调用方不写库）", () => {
    expect(
      buildAppliedDiff({
        titleFrom: "一样的",
        titleTo: "一样的 ",
        before: "内容",
        after: "内容",
      }),
    ).toBeNull();
  });

  it("超过行数上限：截断并标记 truncated", () => {
    const before = Array.from({ length: 40 }, (_, i) => `旧行 ${i}`).join("\n");
    const after = Array.from({ length: 40 }, (_, i) => `新行 ${i}`).join("\n");
    const diff = buildAppliedDiff({
      titleFrom: "t",
      titleTo: "t",
      before,
      after,
      maxLines: 10,
    });
    expect(diff).not.toBeNull();
    expect(diff!.lines.length).toBe(10);
    expect(diff!.truncated).toBe(true);
  });

  it("解析坏数据：返回 null 或过滤非法行，不抛错", () => {
    expect(parseAppliedDiff(null)).toBeNull();
    expect(parseAppliedDiff("")).toBeNull();
    expect(parseAppliedDiff("not-json")).toBeNull();
    expect(parseAppliedDiff('{"titleFrom":"a"}')).toBeNull();
    expect(parseAppliedDiff('{"lines":[]}')).toEqual({
      titleFrom: "",
      titleTo: "",
      added: 0,
      removed: 0,
      truncated: false,
      lines: [],
    });

    const parsed = parseAppliedDiff(
      JSON.stringify({
        titleFrom: "旧",
        titleTo: "新",
        added: "3",
        removed: -1,
        truncated: "yes",
        lines: [
          { kind: "add", text: "+ 新行" },
          { kind: "bogus", text: "非法 kind" },
          { kind: "del", text: 42 },
          { kind: "same", text: " 上下文" },
        ],
      }),
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.added).toBe(0);
    expect(parsed!.removed).toBe(0);
    expect(parsed!.truncated).toBe(false);
    expect(parsed!.lines).toEqual([
      { kind: "add", text: "+ 新行" },
      { kind: "same", text: " 上下文" },
    ]);
  });
});

describe("提案形态口径（表派生）", () => {
  it("有正文的提案：新建 / 合并 / 整篇改写", () => {
    expect([...DOC_PROPOSAL_KINDS]).toEqual(["new_doc", "edit_doc", "merge"]);
  });

  it("算文档改动的提案：整篇改写 / 标签 / 相关主题 / 移动；索引结构不算", () => {
    expect([...CONTENT_CHANGE_PROPOSAL_KINDS]).toEqual([
      "edit_doc",
      "tag_suggestions",
      "link_suggestions",
      "move",
    ]);
    expect(isContentChangeProposalKind("edit_doc")).toBe(true);
    expect(isContentChangeProposalKind("wiki_structure")).toBe(false);
    expect(isContentChangeProposalKind(null)).toBe(false);
  });
});

describe("改动记录守卫（2026-12-26）", () => {
  const read = (path: string) => readFileSync(path, "utf8");
  const schema = read("prisma/schema.prisma");
  const migration = read(
    "prisma/migrations/20261226100000_agent_proposal_applied_diff/migration.sql",
  );
  const review = read("src/lib/agent/review.ts");
  const defs = read("src/lib/agent/proposal-defs.ts");
  const server = read("src/lib/agent/conversation-changes.server.ts");
  const api = read("src/app/api/conversations/[id]/changes/route.ts");
  const tasksQuery = read("src/lib/queries/tasks.ts");
  const pane = read("src/components/chat/ProposalPreviewPane.tsx");

  it("diff 在签收事务内快照落库（不是读时现算）", () => {
    expect(schema).toContain("appliedDiff");
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS "appliedDiff"');
    expect(review).toContain("buildAppliedDiff(");
    expect(review).toContain("appliedDiff: JSON.stringify(appliedDiff)");
  });

  it("改动口径从提案定义表派生，不在组件里另写一份", () => {
    expect(defs).toContain("contentChange");
    expect(defs).toContain("CONTENT_CHANGE_PROPOSAL_KINDS");
    expect(defs).toContain("DOC_PROPOSAL_KINDS");
    expect(pane).toContain('from "@/lib/agent/proposal-defs"');
    expect(pane).not.toContain('export const DOC_PROPOSAL_KINDS');
  });

  it("读模型只认已签收 + 可见性闸 + 被并页排除", () => {
    expect(server).toContain('status: "accepted"');
    expect(server).toContain("CONTENT_CHANGE_PROPOSAL_KINDS");
    expect(server).toContain("loadVisibility(");
    expect(server).toContain("docVisibleWhere(vis)");
    expect(server).toContain("mergedDocWhere()");
    expect(server).toContain("parseAppliedDiff(");
    expect(server).toContain("existing.count += 1");
  });

  it("接口 / 客户端取数走同一读模型", () => {
    expect(api).toContain("loadConversationChangeViews(");
    expect(api).toContain('"Cache-Control": "no-store"');
    expect(tasksQuery).toContain("conversationChangesKey(");
    expect(tasksQuery).toContain("fetchConversationChanges(");
    expect(tasksQuery).toContain("/changes`");
  });

  it("存库行数上限是有限值（不把整篇 diff 塞进提案表）", () => {
    expect(APPLIED_DIFF_MAX_LINES).toBeGreaterThan(0);
    expect(APPLIED_DIFF_MAX_LINES).toBeLessThanOrEqual(500);
  });
});
