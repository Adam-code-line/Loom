/**
 * 文档分类口径的契约测试（领域口径单一来源修复方案 P1）。
 *
 *   npx vitest run verify/doc-taxonomy.test.ts
 *
 * 三层：
 *   1. **等价性**：同一个 `formalDocWhere()` 的 SQL 语义，必须与内存谓词
 *      `isFormalDoc()` 对同一批样本给出相同答案；
 *   2. **语义**：简报（新 brief / 历史标题 / 历史标签）、草稿、主题页、索引页
 *      都不能通过「正式文档」；
 *   3. **架构守卫**：除 taxonomy 外，禁止再手写 `docKind: { notIn }`、
 *      `docKind === "brief"` 或「今日上下文」字面量。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  AGENT_WRITABLE_DOC_KINDS,
  BRIEF_TAG,
  BRIEF_TITLE_PREFIX,
  COMPILED_DOC_KINDS,
  DERIVED_DOC_KINDS,
  DOC_KINDS,
  AUTO_DOC_KINDS,
  INDEX_DOC_KIND,
  MANUAL_DOC_KINDS,
  NON_SOURCE_DOC_KINDS,
  PROFILE_DOC_KIND,
  briefDocWhere,
  formalDocWhere,
  isBriefDoc,
  isFormalDoc,
  isProfileDoc,
  isPublishedDoc,
  isTopicDoc,
  publishedDocWhere,
  TOPIC_DOC_KIND,
} from "../src/lib/documents/taxonomy";

type Row = {
  id: string;
  inbox: boolean;
  docKind: string;
  title: string;
  tags: string[];
  /** 非空 = 已并入其它页（重定向页，合并方案 §4.5）。 */
  mergedIntoDocId?: string | null;
};

/**
 * 极小 where 模拟器：只实现 taxonomy 当前用到的条件。
 * 遇到不认识的条件直接抛错——契约变了就强制更新测试，而不是静默放过。
 */
function matchesWhere(row: Row, where: Record<string, unknown>): boolean {
  for (const [key, value] of Object.entries(where)) {
    if (key === "inbox") {
      if (row.inbox !== value) return false;
      continue;
    }
    if (key === "docKind") {
      const notIn = (value as { notIn?: readonly string[] }).notIn ?? [];
      if (notIn.includes(row.docKind)) return false;
      continue;
    }
    if (key === "NOT") {
      if (matchesWhere(row, value as Record<string, unknown>)) return false;
      continue;
    }
    if (key === "OR") {
      const any = (value as Array<Record<string, unknown>>).some((sub) =>
        matchesWhere(row, sub),
      );
      if (!any) return false;
      continue;
    }
    if (key === "tags") {
      const needle = (value as { contains?: string }).contains ?? "";
      if (!row.tags.some((tag) => `"${tag}"`.includes(needle))) return false;
      continue;
    }
    if (key === "title") {
      const prefix = (value as { startsWith?: string }).startsWith ?? "";
      if (!row.title.startsWith(prefix)) return false;
      continue;
    }
    if (key === "mergedIntoDocId") {
      // 合并方案 §4.5.8：null 表示未并入；被并页对列表 / 检索 / 来源一律不可见。
      if ((row.mergedIntoDocId ?? null) !== value) return false;
      continue;
    }
    throw new Error(`taxonomy 新增了未覆盖的条件「${key}」，请同步更新本测试`);
  }
  return true;
}

const FORMAL_WHERE = formalDocWhere() as unknown as Record<string, unknown>;
const BRIEF_WHERE = briefDocWhere() as unknown as Record<string, unknown>;
const PUBLISHED_WHERE = publishedDocWhere() as unknown as Record<string, unknown>;

const ROWS: Row[] = [
  { id: "plain-note", inbox: false, docKind: "note", title: "前端规范", tags: ["前端"] },
  { id: "plain-session", inbox: false, docKind: "session", title: "一次讨论", tags: [] },
  { id: "plain-empty", inbox: false, docKind: "", title: "未分类", tags: [] },
  { id: "brief-new", inbox: false, docKind: "brief", title: "今日上下文 2026-12-12", tags: ["简报"] },
  { id: "brief-legacy-tag", inbox: false, docKind: "note", title: "历史简报", tags: ["简报"] },
  {
    id: "brief-legacy-title",
    inbox: false,
    docKind: "note",
    title: `${BRIEF_TITLE_PREFIX} 2025-12-06`,
    tags: [],
  },
  { id: "draft", inbox: true, docKind: "note", title: "草稿", tags: ["前端"] },
  { id: "topic", inbox: false, docKind: "synthesis", title: "主题页", tags: ["前端"] },
  // 被并页（重定向主题页）：已转正，但不再作为知识实体出现。
  {
    id: "merged-topic",
    inbox: false,
    docKind: "synthesis",
    title: "已并入的主题页",
    tags: [],
    mergedIntoDocId: "topic",
  },
  { id: "index", inbox: false, docKind: "index", title: "知识库索引", tags: [] },
  { id: "profile", inbox: false, docKind: "profile", title: "我的偏好", tags: [] },
];

function formalIdsBySql(): string[] {
  return ROWS.filter((row) => matchesWhere(row, FORMAL_WHERE)).map((row) => row.id);
}

function formalIdsByPredicate(): string[] {
  return ROWS.filter((row) =>
    isFormalDoc({
      inbox: row.inbox,
      docKind: row.docKind,
      title: row.title,
      tags: row.tags,
      mergedIntoDocId: row.mergedIntoDocId ?? null,
    }),
  ).map((row) => row.id);
}

describe("formalDocWhere / isFormalDoc 等价", () => {
  it("SQL 形态与内存谓词对同一批样本给出相同结果", () => {
    expect(formalIdsBySql()).toEqual(formalIdsByPredicate());
  });

  it("只有普通正式文档通过：简报 / 草稿 / 主题页 / 索引页全部排除", () => {
    expect(formalIdsBySql()).toEqual(["plain-note", "plain-session", "plain-empty"]);
  });

  it("三种简报形态都能被 SQL 与内存谓词同时排除", () => {
    for (const id of ["brief-new", "brief-legacy-tag", "brief-legacy-title"]) {
      const row = ROWS.find((item) => item.id === id)!;
      expect(matchesWhere(row, FORMAL_WHERE)).toBe(false);
      expect(isFormalDoc({ inbox: row.inbox, docKind: row.docKind, title: row.title, tags: row.tags })).toBe(
        false,
      );
      expect(matchesWhere(row, BRIEF_WHERE)).toBe(true);
      expect(isBriefDoc({ docKind: row.docKind, title: row.title, tags: row.tags })).toBe(true);
    }
  });
});

describe("publishedDocWhere / isPublishedDoc 等价", () => {
  it("SQL 形态与内存谓词对同一批样本给出相同结果（被并页也排除）", () => {
    const bySql = ROWS.filter((row) => matchesWhere(row, PUBLISHED_WHERE)).map((row) => row.id);
    const byPredicate = ROWS.filter((row) =>
      isPublishedDoc({ inbox: row.inbox, mergedIntoDocId: row.mergedIntoDocId ?? null }),
    ).map((row) => row.id);
    expect(bySql).toEqual(byPredicate);
    expect(bySql).not.toContain("merged-topic");
  });

  it("已转正 = 非草稿且未被并入：主题页 / 索引页 / 简报都算已转正", () => {
    const ids = ROWS.filter((row) => matchesWhere(row, PUBLISHED_WHERE)).map((row) => row.id);
    expect(ids).toContain("topic");
    expect(ids).toContain("index");
    expect(ids).toContain("brief-new");
    expect(ids).not.toContain("draft");
    expect(ids).not.toContain("merged-topic");
  });

  it("已转正是正式文档的超集（正式文档都满足已转正）", () => {
    for (const id of formalIdsBySql()) {
      const row = ROWS.find((item) => item.id === id)!;
      expect(matchesWhere(row, PUBLISHED_WHERE)).toBe(true);
    }
  });
});

describe("枚举关系", () => {
  it("自动类型是全部 docKind 的子集", () => {
    for (const kind of AUTO_DOC_KINDS) expect(DOC_KINDS).toContain(kind);
  });

  it("编译知识与派生内容都是 docKind 的子集，且编译知识被派生内容包含", () => {
    for (const kind of COMPILED_DOC_KINDS) {
      expect(DOC_KINDS).toContain(kind);
      expect(DERIVED_DOC_KINDS).toContain(kind);
    }
    expect(DERIVED_DOC_KINDS).toContain("brief");
  });

  it("简报标签与标题前缀仍是约定常量，不在分类模块外重复", () => {
    expect(BRIEF_TAG).toBe("简报");
    expect(BRIEF_TITLE_PREFIX).toBe("今日上下文");
  });

  it("主题页类型值是唯一来源，且被编译知识 / 派生内容包含", () => {
    expect(TOPIC_DOC_KIND).toBe("synthesis");
    expect(DOC_KINDS).toContain(TOPIC_DOC_KIND);
    expect(COMPILED_DOC_KINDS).toContain(TOPIC_DOC_KIND);
    expect(DERIVED_DOC_KINDS).toContain(TOPIC_DOC_KIND);
  });

  it("isTopicDoc 与 TOPIC_DOC_KIND 同口径：只认主题页，草稿主题也算主题页", () => {
    expect(isTopicDoc({ docKind: TOPIC_DOC_KIND })).toBe(true);
    expect(isTopicDoc({ docKind: "synthesis" })).toBe(true);
    expect(isTopicDoc({ docKind: "note" })).toBe(false);
    expect(isTopicDoc({ docKind: null })).toBe(false);
  });
});

describe("写入白名单（主流程审查 M3）", () => {
  it("人工可选 = 语义五类 + 画像：不含 index / synthesis / brief", () => {
    expect([...MANUAL_DOC_KINDS]).toEqual([...AUTO_DOC_KINDS, PROFILE_DOC_KIND]);
    for (const kind of [...COMPILED_DOC_KINDS, "brief"] as const) {
      expect(MANUAL_DOC_KINDS as readonly string[]).not.toContain(kind);
    }
  });

  it("画像不在语义自动分类里（AI 不会把普通文档改成画像，也不会改回来）", () => {
    expect(AUTO_DOC_KINDS as readonly string[]).not.toContain(PROFILE_DOC_KIND);
    expect(DOC_KINDS).toContain(PROFILE_DOC_KIND);
  });

  it("画像不是正式文档：不进编译素材 / 不作为主题来源", () => {
    const row = ROWS.find((item) => item.id === "profile")!;
    expect(matchesWhere(row, FORMAL_WHERE)).toBe(false);
    expect(isFormalDoc({ inbox: row.inbox, docKind: row.docKind, title: row.title, tags: row.tags })).toBe(
      false,
    );
    expect(isProfileDoc({ docKind: row.docKind })).toBe(true);
    expect(NON_SOURCE_DOC_KINDS as readonly string[]).toContain(PROFILE_DOC_KIND);
  });

  it("Agent 可写 = 全部 docKind 去掉 index，且保住 brief / synthesis 产出", () => {
    expect([...AGENT_WRITABLE_DOC_KINDS].sort()).toEqual(
      DOC_KINDS.filter((kind) => kind !== INDEX_DOC_KIND).sort(),
    );
    expect(AGENT_WRITABLE_DOC_KINDS).toContain("brief");
    expect(AGENT_WRITABLE_DOC_KINDS).toContain(TOPIC_DOC_KIND);
    expect(AGENT_WRITABLE_DOC_KINDS as readonly string[]).not.toContain(INDEX_DOC_KIND);
  });

  it("人工白名单是 Agent 白名单的子集（人工能设的 Agent 都能提案）", () => {
    for (const kind of MANUAL_DOC_KINDS) {
      expect(AGENT_WRITABLE_DOC_KINDS as readonly string[]).toContain(kind);
    }
  });
});

describe("架构守卫：分类口径只能有一份", () => {
  const ROOTS = ["src/lib", "src/app", "src/components"];
  const OWNER = join("src", "lib", "documents", "taxonomy.ts");
  const FORBIDDEN: Array<{ name: string; pattern: RegExp }> = [
    { name: "手写 docKind notIn 过滤", pattern: /docKind:\s*\{\s*notIn:\s*\[/ },
    {
      name: "手写编译/派生 docKind 集合（in 字面量数组，改用 [...COMPILED_DOC_KINDS] / [...DERIVED_DOC_KINDS]）",
      pattern: /docKind:\s*\{\s*in:\s*\[[^\]]*"(?:index|synthesis|brief)"[^\]]*\]/,
    },
    { name: "手写 docKind === \"brief\"", pattern: /docKind\s*===?\s*"brief"/ },
    {
      name: "手写主题页类型字面量（改用 TOPIC_DOC_KIND / isTopicDoc）",
      pattern: /docKind\s*[!=]==?\s*"synthesis"|docKind:\s*"synthesis"/,
    },
    { name: "手写「今日上下文」标题前缀", pattern: /["'`]今日上下文["'`]/ },
  ];

  function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return walk(path);
      return /\.tsx?$/.test(entry.name) ? [path] : [];
    });
  }

  it("除 taxonomy.ts 外，没有文件再复制分类判定", () => {
    const offenders: string[] = [];
    for (const root of ROOTS) {
      for (const file of walk(root)) {
        if (file === OWNER) continue;
        const lines = readFileSync(file, "utf8").split("\n");
        lines.forEach((line, index) => {
          const trimmed = line.trimStart();
          if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
          for (const rule of FORBIDDEN) {
            if (rule.pattern.test(line)) offenders.push(`${file}:${index + 1} ${rule.name}`);
          }
        });
      }
    }
    expect(offenders).toEqual([]);
  });
});
