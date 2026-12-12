/**
 * 索引快照生成与写入决策回归（Wiki统一索引树方案 §八、§9.3）回归：纯函数直测，不连库。
 *
 *   npx vitest run verify/wiki-index.test.ts
 *
 * 覆盖：
 *   1. 统一树递归 → 索引 / 子索引 / 主题 / 来源文档的目录结构、哈希稳定（幂等前提）
 *   2. 未归入索引的主题仍有出口，空树不造目录
 *   3. 标题里的链接破坏字符被替换；来源文档使用稳定的 /docs/<id>
 *   4. 写入决策：新建 / 更新 / 不变 / 人改冻结 / force 恢复
 */
import { describe, expect, it } from "vitest";

import { INDEX_DOC_KIND, TOPIC_DOC_KIND } from "../src/lib/documents/taxonomy";
import { contentHash } from "../src/lib/wiki/content-hash";
import { decideIndexWrite } from "../src/lib/wiki/ensure-index";
import {
  buildWikiIndexTree,
  type BuildWikiIndexTreeInput,
  type WikiNodeDocument,
} from "../src/lib/wiki/index-tree";
import {
  buildIndexPage,
  INDEX_PAGE_TITLE,
  isIndexSnapshotDoc,
} from "../src/lib/wiki/index-page";

function indexDoc(
  id: string,
  overrides: Partial<WikiNodeDocument> = {},
): WikiNodeDocument {
  return {
    id,
    title: id,
    docKind: INDEX_DOC_KIND,
    inbox: false,
    pinned: false,
    updatedAt: 0,
    sourceDocIds: [],
    summary: "",
    ...overrides,
  };
}

function topicDoc(
  id: string,
  sourceDocIds: string[] = [],
  overrides: Partial<WikiNodeDocument> = {},
): WikiNodeDocument {
  return {
    id,
    title: id,
    docKind: TOPIC_DOC_KIND,
    inbox: false,
    pinned: false,
    updatedAt: Date.UTC(2026, 11, 9),
    sourceDocIds,
    summary: "一句话导语",
    ...overrides,
  };
}

function navigation(overrides: Partial<BuildWikiIndexTreeInput>) {
  return buildWikiIndexTree({ rows: [], documents: [], ...overrides });
}

describe("buildIndexPage", () => {
  it("统一树递归：索引 → 子索引 → 主题 → 来源，来源用 /docs/<id>", () => {
    const tree = navigation({
      rows: [
        { documentId: "tech", parentId: null, position: 0 },
        { documentId: "web", parentId: "tech", position: 0 },
        { documentId: "frontend", parentId: "web", position: 0 },
      ],
      documents: [
        indexDoc("tech", { title: "技术" }),
        indexDoc("web", { title: "前端" }),
        topicDoc("frontend", ["cors"], { title: "前端入门" }),
      ],
      sourceDocs: [{ id: "cors", title: "CORS 笔记", updatedAt: 0 }],
    });

    const page = buildIndexPage({ navigation: tree, totalDocs: 6 });
    expect(page.title).toBe(INDEX_PAGE_TITLE);
    expect(page.content).toContain("## 技术（1 个主题）");
    expect(page.content).toContain("### 前端（1 个主题）");
    expect(page.content).toContain(
      "- [[前端入门]] — 一句话导语（1 篇来源 · 更新于 2026-12-09）",
    );
    expect(page.content).toContain("  - [CORS 笔记](/docs/cors)");
    expect(page.content).toContain("共 2 个索引 · 1 个主题 · 来源记录 1 篇 · 覆盖 1 / 6 篇文档");
    expect(page.topicIds).toEqual(["frontend"]);
  });

  it("同一棵树 → 同一哈希（重建幂等的前提，与输入行顺序无关）", () => {
    const documents = [
      topicDoc("a", [], { title: "乙" }),
      topicDoc("b", [], { title: "甲" }),
    ];
    const first = navigation({ documents });
    const second = navigation({ documents: [...documents].reverse() });
    const pageA = buildIndexPage({ navigation: first });
    const pageB = buildIndexPage({ navigation: second });
    expect(pageA.hash).toBe(pageB.hash);
    expect(pageA.content).toBe(pageB.content);
  });

  it("未归入索引的主题有独立出口，不被快照丢掉", () => {
    const tree = navigation({
      rows: [{ documentId: "loose", parentId: null, position: 0 }],
      documents: [topicDoc("loose", [], { title: "散落主题" })],
    });
    const page = buildIndexPage({ navigation: tree });
    expect(page.content).toContain("## 未归入索引（1）");
    expect(page.content).toContain("- [[散落主题]]");
    expect(page.topicIds).toEqual(["loose"]);
  });

  it("空主题集合：不生成目录，只给空态提示", () => {
    const page = buildIndexPage({ navigation: navigation({}) });
    expect(page.content).toContain("还没有主题页");
    expect(page.content).not.toContain("未归入索引");
    expect(page.topicIds).toEqual([]);
  });

  it("标题里的 [ ] | # 被替换，不破坏双链与 Markdown 链接", () => {
    const tree = navigation({
      rows: [{ documentId: "t", parentId: null, position: 0 }],
      documents: [
        indexDoc("idx", { title: "索引" }),
        topicDoc("t", ["doc_1"], { title: "A|B#C[D]" }),
      ],
      sourceDocs: [{ id: "doc_1", title: "来源[1]", updatedAt: 0 }],
    });
    const page = buildIndexPage({ navigation: tree });
    expect(page.content).toContain("[[A｜B＃C［D］]]");
    expect(page.content).toContain("[来源［1］](/docs/doc_1)");
  });
});

describe("快照身份（页面装配用）", () => {
  it("只有固定标题的索引页是全局快照，普通索引页仍展示目录", () => {
    expect(isIndexSnapshotDoc({ docKind: INDEX_DOC_KIND, title: INDEX_PAGE_TITLE })).toBe(true);
    expect(isIndexSnapshotDoc({ docKind: INDEX_DOC_KIND, title: "技术" })).toBe(false);
    expect(isIndexSnapshotDoc({ docKind: TOPIC_DOC_KIND, title: INDEX_PAGE_TITLE })).toBe(false);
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
