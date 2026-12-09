/**
 * [[双链]] 词法回归（智库实施方案 P3）：纯函数，不连库。
 *
 *   npx vitest run verify/wiki-links.test.ts
 *
 * 两条硬规矩都锁死：围栏/行内代码里的 [[ ]] 不是链接；标题是双链的用户语言
 * （解析不认 id，id 由落库/渲染时解析）。
 */
import { describe, expect, it } from "vitest";

import { parseWikiLinks, renderWikiLinks } from "../src/lib/wiki/wiki-links";

describe("parseWikiLinks 解析", () => {
  it("三种基础形态：裸 / 别名 / 锚点 / 组合", () => {
    expect(parseWikiLinks("见 [[定价策略]]")).toEqual([{ target: "定价策略" }]);
    expect(parseWikiLinks("见 [[定价策略|旧版笔记]]")).toEqual([
      { target: "定价策略", alias: "旧版笔记" },
    ]);
    expect(parseWikiLinks("见 [[定价策略#竞争分析]]")).toEqual([
      { target: "定价策略", anchor: "竞争分析" },
    ]);
    expect(parseWikiLinks("[[定价策略#竞争分析|详见这里]]")).toEqual([
      { target: "定价策略", anchor: "竞争分析", alias: "详见这里" },
    ]);
  });

  it("同目标去重保序；不同目标全保留", () => {
    const refs = parseWikiLinks("[[a]] 中 [[b]] 又 [[a]] 尾 [[ c |带空格]]");
    expect(refs.map((r) => r.target)).toEqual(["a", "b", "c"]);
    expect(refs[2].alias).toBe("带空格");
  });

  it("块围栏里的 [[ ]] 不是链接（与 ``` 词法共存——硬规矩）", () => {
    const content = [
      "正文 [[真链接]]",
      "",
      "```chart",
      '{ "title": "假 [[围栏链接]]" }',
      "```",
      "",
      "~~~",
      "波浪围栏 [[也不算]]",
      "~~~",
    ].join("\n");
    expect(parseWikiLinks(content)).toEqual([{ target: "真链接" }]);
  });

  it("行内代码里的 [[ ]] 不是链接", () => {
    expect(parseWikiLinks("用 `[[代码里的]]` 而不是 [[真链接]]")).toEqual([
      { target: "真链接" },
    ]);
  });

  it("坏形态安全忽略：空目标、单括号；带内层 [ 的闭合形态按合法解析", () => {
    expect(parseWikiLinks("[[ ]] [[|别名]] [单框 [x]]")).toEqual([]);
    // [[未闭合 单框 [x]] 有完整的 ]] 收尾，按词法就是合法链接（内层 [ 保留）。
    expect(parseWikiLinks("[[未闭合 单框 [x]]")).toEqual([{ target: "未闭合 单框 [x" }]);
    // 真正的未闭合（没有 ]]）不解析。
    expect(parseWikiLinks("[[真的没闭合")).toEqual([]);
  });
});

describe("renderWikiLinks 渲染预处理", () => {
  const resolve = (t: string) => (t === "定价策略" ? "doc_abc" : null);

  it("已解析 → 内部链接（/docs/<id>，锚点进 title 提示）", () => {
    expect(renderWikiLinks("见 [[定价策略#竞争分析|这里]]", resolve)).toBe(
      '见 [这里](/docs/doc_abc "「定价策略」的 竞争分析 节")',
    );
  });

  it("未解析 → ghost 链接（去文档区搜标题）", () => {
    expect(renderWikiLinks("见 [[还没写的页]]", resolve)).toBe(
      '见 [还没写的页](/docs/all?q=%E8%BF%98%E6%B2%A1%E5%86%99%E7%9A%84%E9%A1%B5 "智库里还没有「还没写的页」")',
    );
  });

  it("围栏与行内代码原样保留", () => {
    const content = [
      "```",
      "[[围栏里的]]",
      "```",
      "",
      "行内 `[[代码里的]]` 与 [[真链接]]",
    ].join("\n");
    expect(renderWikiLinks(content, resolve)).toBe(
      ['```', "[[围栏里的]]", "```", "", '行内 `[[代码里的]]` 与 [真链接](/docs/all?q=%E7%9C%9F%E9%93%BE%E6%8E%A5 "智库里还没有「真链接」")'].join("\n"),
    );
  });

  it("resolve 恒 null（对话区无映射）时全部变 ghost，链接语义仍可见", () => {
    expect(renderWikiLinks("[[a]] [[b|别]]", () => null)).toContain("](/docs/all?q=a");
    expect(renderWikiLinks("[[a]] [[b|别]]", () => null)).toContain("[别](/docs/all?q=b");
  });

  it("空目标原样保留，不当链接吃掉", () => {
    expect(renderWikiLinks("[[ ]] 文本", resolve)).toBe("[[ ]] 文本");
  });

  it("标签里的方括号换全角，不破坏 md 链接", () => {
    const out = renderWikiLinks("[[带[括]号]]", () => "doc_x");
    expect(out).toBe('[带［括］号](/docs/doc_x "带[括]号")');
  });
});
