/**
 * 主题页来源声明归一（主题页编译一致性方案 P0-1）的纯逻辑回归。
 *
 *   npx vitest run verify/wiki-sources.test.ts
 *
 * 这里锁两条契约：正文引用解析（服务端兜底）与来源并集（只增不减）。
 * 可见性过滤（filterVisibleSourceIds）需要真库，由 `scripts/backfill-topic-sources.ts`
 * 的 dry-run 与冒烟脚本覆盖，不在 verify 里连库。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

import { extractDocIdRefs, unionSourceDocIds } from "../src/lib/wiki/sources";

describe("extractDocIdRefs", () => {
  it("按出现顺序提取并去重", () => {
    const content =
      "结论见 [doc_a1b2c3d4] 与 [doc_e5f6g7h8]，重复引用 [doc_a1b2c3d4] 只算一次。";
    expect(extractDocIdRefs(content)).toEqual(["doc_a1b2c3d4", "doc_e5f6g7h8"]);
  });

  it("6–16 位 base36 才算引用：过短 / 过长 / 大写 / 别的前缀都不认", () => {
    const content = [
      "doc_abc12", // 5 位：太短
      "doc_abc123", // 6 位：命中
      "doc_0123456789abcdef", // 16 位：命中
      "doc_0123456789abcdefg", // 17 位：太长
      "doc_ABC123", // 大写不在生成口径内
      "idoc_abcdef", // 必须从 doc_ 起
    ].join(" ");
    expect(extractDocIdRefs(content)).toEqual(["doc_abc123", "doc_0123456789abcdef"]);
  });

  it("没有引用时返回空数组", () => {
    expect(extractDocIdRefs("只有普通正文，没有引用。")).toEqual([]);
  });
});

describe("unionSourceDocIds", () => {
  it("只增不减：现有顺序保留，新增按传入顺序追加", () => {
    expect(unionSourceDocIds(["a", "b"], ["c", "a"])).toEqual(["a", "b", "c"]);
  });

  it("去自引、跳过空白 id", () => {
    expect(unionSourceDocIds(["a"], ["self", "  ", "b"], { excludeId: "self" })).toEqual([
      "a",
      "b",
    ]);
  });

  it("重复并集幂等", () => {
    const once = unionSourceDocIds(["a"], ["b", "c"]);
    expect(unionSourceDocIds(once, ["b", "c"])).toEqual(once);
  });
});

describe("写入口径守卫", () => {
  it("wiki_upsert 写库前必须走 filterVisibleSourceIds，不能直写模型入参", () => {
    const source = readFileSync("src/lib/wiki/upsert.ts", "utf8");
    expect(source).toContain("filterVisibleSourceIds(");
    expect(source).not.toContain("sourceDocIds: input.sourceDocIds");
  });
});
