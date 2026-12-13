/**
 * 「让 AI 整理索引」提案（索引树可视化维护与自动归位方案 §8 P3）。
 *
 * 只测纯函数（schema / 审阅视图映射），不拉数据库：
 *   - payload 的形状与上限是签收侧的唯一前提，空动作 / 越界一律拒绝；
 *   - 审阅视图必须把 id 翻成人话（谁移到哪、从根目录开始），坏负载标 broken。
 */
import { describe, expect, test } from "vitest";

import {
  parseProposalPayload,
  type WikiStructurePayload,
} from "../src/lib/agent/proposals";
import { toPendingProposalView } from "../src/lib/agent/views";
import { WIKI_STRUCTURE_PROPOSAL_LIMITS } from "../src/lib/wiki/limits";

const move = (documentId: string, parentId: string | null) => ({ documentId, parentId });

describe("wiki_structure payload schema", () => {
  test("合法的移动 + 新建可以解析", () => {
    const payload = {
      summary: "把散落的检索主题收进「技术」索引",
      moves: [move("topic-a", "index-tech"), move("topic-b", null)],
      creates: [{ title: "检索", parentId: "index-tech" }],
    };
    const parsed = parseProposalPayload("wiki_structure", JSON.stringify(payload));
    expect(parsed).not.toBeNull();
    const p = parsed as WikiStructurePayload;
    expect(p.moves).toHaveLength(2);
    expect(p.creates[0]).toEqual({ title: "检索", parentId: "index-tech" });
  });

  test("moves 与 creates 都为空 → 拒绝（没有动作的提案不许落库）", () => {
    expect(
      parseProposalPayload(
        "wiki_structure",
        JSON.stringify({ summary: "什么都不改", moves: [], creates: [] }),
      ),
    ).toBeNull();
  });

  test("移动数量超过上限 → 拒绝", () => {
    const moves = Array.from(
      { length: WIKI_STRUCTURE_PROPOSAL_LIMITS.maxMoves + 1 },
      (_, i) => move(`topic-${i}`, "index-tech"),
    );
    expect(
      parseProposalPayload(
        "wiki_structure",
        JSON.stringify({ summary: "全量重排", moves, creates: [] }),
      ),
    ).toBeNull();
  });

  test("新建数量超过上限 → 拒绝", () => {
    const creates = Array.from(
      { length: WIKI_STRUCTURE_PROPOSAL_LIMITS.maxCreates + 1 },
      (_, i) => ({ title: `索引 ${i}`, parentId: null }),
    );
    expect(
      parseProposalPayload(
        "wiki_structure",
        JSON.stringify({ summary: "建一堆索引", moves: [], creates }),
      ),
    ).toBeNull();
  });

  test("坏值（标题为空 / summary 缺失 / position 非法）→ 拒绝", () => {
    expect(
      parseProposalPayload(
        "wiki_structure",
        JSON.stringify({ summary: "x", moves: [], creates: [{ title: "  ", parentId: null }] }),
      ),
    ).toBeNull();
    expect(
      parseProposalPayload("wiki_structure", JSON.stringify({ moves: [move("a", null)] })),
    ).toBeNull();
    expect(
      parseProposalPayload(
        "wiki_structure",
        JSON.stringify({
          summary: "x",
          moves: [{ documentId: "a", parentId: null, position: -1 }],
          creates: [],
        }),
      ),
    ).toBeNull();
  });

  test("上限常量保持方案口径", () => {
    expect(WIKI_STRUCTURE_PROPOSAL_LIMITS.maxMoves).toBe(20);
    expect(WIKI_STRUCTURE_PROPOSAL_LIMITS.maxCreates).toBe(8);
    expect(WIKI_STRUCTURE_PROPOSAL_LIMITS.candidateMinTopics).toBe(3);
  });
});

describe("wiki_structure 审阅视图", () => {
  const row = {
    id: "p1",
    kind: "wiki_structure",
    rationale: "收拢散落主题",
    createdAt: new Date(),
    taskId: "t1",
    targetDocId: null,
    payload: JSON.stringify({
      summary: "把检索主题收进「技术」索引",
      moves: [move("topic-a", "index-tech"), move("topic-b", null)],
      creates: [{ title: "检索", parentId: "index-tech" }],
    }),
  };
  const titles: Record<string, string> = {
    "topic-a": "向量检索",
    "topic-b": "冷启动",
    "index-tech": "技术",
  };

  test("移动 / 新建都翻译成标题，父级为 null 显示根目录", () => {
    const view = toPendingProposalView({
      row,
      task: { kind: "wiki_organize", goal: "整理索引" },
      doc: undefined,
      folderPathOf: () => "",
      docTitleOf: (id) => titles[id],
    });
    expect(view.broken).toBeUndefined();
    expect(view.structure?.summary).toContain("检索主题");
    expect(view.structure?.moves).toEqual([
      { documentId: "topic-a", title: "向量检索", parentLabel: "技术" },
      { documentId: "topic-b", title: "冷启动", parentLabel: "根目录" },
    ]);
    expect(view.structure?.creates[0]).toEqual({ title: "检索", parentLabel: "技术" });
  });

  test("节点已不可见时如实标注，不猜标题", () => {
    const view = toPendingProposalView({
      row,
      task: { kind: "wiki_organize", goal: "整理索引" },
      doc: undefined,
      folderPathOf: () => "",
      docTitleOf: () => undefined,
    });
    expect(view.structure?.moves[0].title).toContain("已不可见");
    expect(view.structure?.moves[1].parentLabel).toBe("根目录");
  });

  test("坏负载标 broken（审阅界面提示拒绝，而不是渲染半个结构）", () => {
    const view = toPendingProposalView({
      row: { ...row, payload: "{not json" },
      task: { kind: "wiki_organize", goal: "整理索引" },
      doc: undefined,
      folderPathOf: () => "",
    });
    expect(view.broken).toBe(true);
    expect(view.structure).toBeUndefined();
  });
});
