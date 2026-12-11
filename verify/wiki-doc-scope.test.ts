/**
 * 「正式文档」取数口径的契约测试（主题页编译一致性与自动化方案 §12.3 的回归）。
 *
 *   npx vitest run verify/wiki-doc-scope.test.ts
 *
 * 两层：
 *   1. **语义层**：用最小的 where 模拟器，验证 8 类文档里只有普通正式文档能通过
 *      —— 简报（新 brief / 历史 note+「简报」标签）必须被排除。这是真实出过的
 *      bug：首页漏排简报，《今日上下文》被算成「前端」的待并入文档且永远并不掉。
 *   2. **架构层**：禁止其它文件再手写 `docKind: { notIn: [...] }`。
 *      同一个业务定义散成多份，必然漂移；这条守卫让"再抄一份"直接红灯。
 *
 * 只测取数口径，不连库：真正的 SQL 由 `formalDocWhere()` 生成，这里验证的是
 * 「它到底排除了什么」，以及「有没有人绕过它」。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { formalDocWhere } from "../src/lib/wiki/sources";

type Row = { id: string; inbox: boolean; docKind: string; tags: string[] };

/**
 * 极小 where 模拟器：只实现 `formalDocWhere` 当前用到的条件。
 * 遇到不认识的条件直接抛错——契约变了就强制更新测试，而不是静默放过。
 */
function matchesFormalDoc(row: Row, where: Record<string, unknown>): boolean {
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
      // contains 形如 `"简报"`：去掉两端引号后按标签精确比较。
      const raw = (value as { tags?: { contains?: string } }).tags?.contains ?? "";
      const needle = raw.replace(/^"|"$/g, "");
      if (needle && row.tags.includes(needle)) return false;
      continue;
    }
    throw new Error(`formalDocWhere 新增了未覆盖的条件「${key}」，请同步更新本测试`);
  }
  return true;
}

const WHERE = formalDocWhere() as unknown as Record<string, unknown>;

describe("formalDocWhere：正式文档的判定", () => {
  const rows: Row[] = [
    { id: "plain-note", inbox: false, docKind: "note", tags: ["前端"] },
    { id: "plain-session", inbox: false, docKind: "session", tags: [] },
    { id: "brief-new", inbox: false, docKind: "brief", tags: ["简报"] },
    { id: "brief-legacy-note", inbox: false, docKind: "note", tags: ["简报"] },
    { id: "brief-legacy-session", inbox: false, docKind: "session", tags: ["简报"] },
    { id: "draft", inbox: true, docKind: "note", tags: ["前端"] },
    { id: "topic", inbox: false, docKind: "synthesis", tags: ["前端"] },
    { id: "index", inbox: false, docKind: "index", tags: [] },
  ];

  it("只有普通正式文档通过：简报 / 草稿 / 主题页 / 索引页全部排除", () => {
    const kept = rows.filter((row) => matchesFormalDoc(row, WHERE)).map((row) => row.id);
    expect(kept).toEqual(["plain-note", "plain-session"]);
  });

  it("新简报靠 docKind=brief 排除", () => {
    expect(matchesFormalDoc(rows[2], WHERE)).toBe(false);
  });

  it("历史简报 docKind 是 note/session，只能靠「简报」标签排除", () => {
    expect(matchesFormalDoc(rows[3], WHERE)).toBe(false);
    expect(matchesFormalDoc(rows[4], WHERE)).toBe(false);
  });

  it("aiTags 不参与判定：只看 tags，避免模型标签污染类型判断", () => {
    // 《今日上下文 2026-12-06》的真实形态：tags=["简报"]，aiTags 却含「前端」。
    const brief = { ...rows[3], tags: ["简报"] };
    expect(matchesFormalDoc(brief, WHERE)).toBe(false);
  });
});

describe("架构守卫：取数口径只能有一份", () => {
  const ROOTS = ["src/lib/wiki", "src/lib/agent", "src/lib/documents"];
  /** 唯一允许出现 notIn 手写的地方：口径本身的定义处。 */
  const OWNER = join("src", "lib", "wiki", "sources.ts");
  /** 手写的 docKind 排除（注释不算）。 */
  const HANDWRITTEN = /docKind:\s*\{\s*notIn:\s*\[/;

  function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return walk(path);
      return /\.tsx?$/.test(entry.name) ? [path] : [];
    });
  }

  it("除 sources.ts 外，没有文件再手写 docKind notIn 过滤", () => {
    const offenders: string[] = [];
    for (const root of ROOTS) {
      for (const file of walk(root)) {
        if (file === OWNER) continue;
        const hit = readFileSync(file, "utf8")
          .split("\n")
          .some((line) => {
            const trimmed = line.trimStart();
            if (trimmed.startsWith("//") || trimmed.startsWith("*")) return false;
            return HANDWRITTEN.test(line);
          });
        if (hit) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});
