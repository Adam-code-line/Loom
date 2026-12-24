/**
 * 来源关系表（批 4 R2）的回归：纯函数直测 + 写入路径静态守卫。
 *
 *   npx vitest run verify/doc-sources.test.ts
 *
 * 覆盖：
 *   1. 同步计划：新建 / 删除 / auto 翻转，幂等；
 *   2. 读侧合并：成员以关系表为准、顺序沿用 JSON、无关系行回落 JSON；
 *   3. 同步入口对内存替身跑两遍：第二遍为空计划（双写幂等）；
 *   4. 静态守卫：写 `sourceDocIds` 的路径必须同时调 `syncDocumentSources`；
 *   5. 迁移文本包含 JSON 回填（存量数据不丢）。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  isEmptyPlan,
  planSourceSync,
  resolveSourceDocIds,
  syncDocumentSources,
  type SourceDb,
  type SourceRowLike,
} from "../src/lib/documents/sources";

const ROOT = path.resolve(__dirname, "..");

function read(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8");
}

/** 内存替身：只要行为与 Prisma 委托一致就够（sort 保证断言稳定）。 */
function fakeDb(seed: Array<{ docId: string; sourceDocId: string; auto: boolean }> = []) {
  const rows = [...seed];
  const db: SourceDb = {
    documentSource: {
      async findMany({ where }: { where: { docId: string }; select: unknown }) {
        return rows
          .filter((row) => row.docId === where.docId)
          .map((row) => ({ sourceDocId: row.sourceDocId, auto: row.auto }))
          .sort((a, b) => a.sourceDocId.localeCompare(b.sourceDocId));
      },
      async createMany({ data }: { data: Array<{ docId: string; sourceDocId: string; auto: boolean }> }) {
        for (const item of data) {
          const exists = rows.some(
            (row) => row.docId === item.docId && row.sourceDocId === item.sourceDocId,
          );
          if (!exists) rows.push({ ...item });
        }
        return { count: data.length };
      },
      async deleteMany({ where }: { where: { docId: string; sourceDocId: { in: string[] } } }) {
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          const row = rows[i];
          if (row.docId === where.docId && where.sourceDocId.in.includes(row.sourceDocId)) {
            rows.splice(i, 1);
          }
        }
        return { count: before - rows.length };
      },
      async updateMany({
        where,
        data,
      }: {
        where: { docId: string; sourceDocId: { in: string[] } };
        data: { auto: boolean };
      }) {
        let count = 0;
        for (const row of rows) {
          if (row.docId === where.docId && where.sourceDocId.in.includes(row.sourceDocId)) {
            row.auto = data.auto;
            count += 1;
          }
        }
        return { count };
      },
    },
  };
  return { db, rows };
}

describe("同步计划（planSourceSync）", () => {
  const existing: SourceRowLike[] = [
    { sourceDocId: "doc_a", auto: false },
    { sourceDocId: "doc_b", auto: true },
    { sourceDocId: "doc_gone", auto: false },
  ];

  it("新建 / 删除 / auto 翻转三类差异各归其位", () => {
    const plan = planSourceSync(existing, ["doc_a", "doc_b", "doc_new"], ["doc_new"]);
    expect(plan.create).toEqual(["doc_new"]);
    expect(plan.remove).toEqual(["doc_gone"]);
    expect(plan.autoOn).toEqual([]);
    expect(plan.autoOff).toEqual(["doc_b"]);
  });

  it("auto 名册只认来源集合内的 id（集合外的忽略）", () => {
    const plan = planSourceSync(existing, ["doc_a"], ["doc_b"]);
    expect(plan.autoOn).toEqual([]);
    expect(plan.autoOff).toEqual([]);
    expect(plan.remove).toEqual(["doc_b", "doc_gone"]);
  });

  it("同一状态再算一次是空计划（幂等）", () => {
    const current: SourceRowLike[] = [
      { sourceDocId: "doc_a", auto: false },
      { sourceDocId: "doc_b", auto: true },
    ];
    const plan = planSourceSync(current, ["doc_a", "doc_b"], ["doc_b"]);
    expect(isEmptyPlan(plan)).toBe(true);
  });
});

describe("读侧合并（resolveSourceDocIds）", () => {
  it("没有关系行时整体回落 JSON 并去重", () => {
    expect(resolveSourceDocIds(["doc_a", "doc_a", "doc_b"], undefined)).toEqual([
      "doc_a",
      "doc_b",
    ]);
  });

  it("成员以关系表为准：JSON 里多出的视为已撤销，不复活", () => {
    expect(resolveSourceDocIds(["doc_a", "doc_removed"], ["doc_a"])).toEqual(["doc_a"]);
  });

  it("顺序沿用 JSON，关系表多出的追加在末尾", () => {
    expect(resolveSourceDocIds(["doc_b", "doc_a"], ["doc_a", "doc_b", "doc_c"])).toEqual([
      "doc_b",
      "doc_a",
      "doc_c",
    ]);
  });

  it("空白 / 重复 id 被清理", () => {
    expect(resolveSourceDocIds([" ", "doc_a"], ["doc_a", "doc_a", ""])).toEqual(["doc_a"]);
  });
});

describe("同步入口（syncDocumentSources）", () => {
  it("首写建行、二次为空计划、收缩时删行", async () => {
    const { db, rows } = fakeDb();
    const first = await syncDocumentSources(db, "topic_1", ["doc_a", "doc_b"], ["doc_b"], "auto");
    expect(first.create.sort()).toEqual(["doc_a", "doc_b"]);
    expect(rows.filter((row) => row.auto).map((row) => row.sourceDocId)).toEqual(["doc_b"]);

    const second = await syncDocumentSources(db, "topic_1", ["doc_a", "doc_b"], ["doc_b"]);
    expect(isEmptyPlan(second)).toBe(true);

    const third = await syncDocumentSources(db, "topic_1", ["doc_a"]);
    expect(third.remove).toEqual(["doc_b"]);
    expect(rows.map((row) => row.sourceDocId)).toEqual(["doc_a"]);
  });

  it("auto 从 false 翻成 true（人工并入后被自动名册接管）", async () => {
    const { db, rows } = fakeDb([{ docId: "topic_1", sourceDocId: "doc_a", auto: false }]);
    const plan = await syncDocumentSources(db, "topic_1", ["doc_a"], ["doc_a"], "auto");
    expect(plan.autoOn).toEqual(["doc_a"]);
    expect(rows[0].auto).toBe(true);
  });
});

describe("静态守卫：写 sourceDocIds 的路径都双写关系表", () => {
  const writePaths = [
    "src/lib/wiki/upsert.ts",
    "src/lib/agent/review.ts",
    "src/lib/agent/finalize.ts",
    "src/lib/wiki/sources.ts",
    "scripts/backfill-topic-sources.ts",
  ];

  it.each(writePaths)("%s 调用了 syncDocumentSources", (relative) => {
    const source = read(relative);
    expect(source).toContain("syncDocumentSources");
  });

  it("关系表的写入只经 lib/documents/sources.ts（不出现裸 documentSource 写）", () => {
    const guarded = [
      "src/lib/wiki/upsert.ts",
      "src/lib/agent/review.ts",
      "src/lib/agent/finalize.ts",
      "src/lib/wiki/sources.ts",
      "scripts/backfill-topic-sources.ts",
    ];
    for (const relative of guarded) {
      const source = read(relative);
      expect(source.includes("documentSource")).toBe(false);
    }
  });

  it("读路径（Wiki 首页 / 体检）走关系表 helper，不直接 parse JSON 列", () => {
    expect(read("src/lib/wiki/load.ts")).toContain("loadSourceDocIdsMap");
    expect(read("src/lib/agent/precompute.ts")).toContain("loadSourceDocIdsMap");
  });
});

describe("迁移文件", () => {
  const sql = read("prisma/migrations/20261224180000_document_source/migration.sql");

  it("建表 + 唯一约束 + 级联外键", () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "DocumentSource"');
    expect(sql).toContain('"DocumentSource_docId_sourceDocId_key"');
    expect(sql).toContain('ON DELETE CASCADE');
  });

  it("从 sourceDocIds JSON 回填（含 auto 名册）", () => {
    expect(sql).toContain("jsonb_array_elements_text");
    expect(sql).toContain("jsonb_exists");
    expect(sql).toContain("ON CONFLICT");
  });
});
