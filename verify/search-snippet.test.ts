/**
 * 搜索摘要清洗回归（docs/04-知识区与Wiki/知识库左栏与搜索优化方案.md §四 P3）。
 *
 *   npx vitest run verify/search-snippet.test.ts
 *
 * 锁的是结果摘要的口径：代码围栏不进入摘要、链接只留文字、
 * 命中词出现在窗口内、清洗为空时回退空串。
 */
import { describe, expect, it } from "vitest";

import { buildSearchSnippet } from "../src/lib/search/snippet";

describe("buildSearchSnippet", () => {
  it("整段代码围栏（含内容）被剔除", () => {
    const text = "开场说明\n```ts\nconst secret = 42;\n```\n结尾说明";
    const snippet = buildSearchSnippet(text, "开场");
    expect(snippet).toContain("开场说明");
    expect(snippet).not.toContain("const");
    expect(snippet).not.toContain("```");
  });

  it("链接只留文字，图片与地址被丢弃", () => {
    const text = "参考[设计文档](https://example.com/a?token=1)与![截图](https://x/y.png)";
    const snippet = buildSearchSnippet(text, "设计");
    expect(snippet).toContain("设计文档");
    expect(snippet).not.toContain("https://");
    expect(snippet).not.toContain("截图");
  });

  it("行内代码去反引号", () => {
    expect(buildSearchSnippet("调用 `useEffect` 处理副作用", "useEffect")).toBe(
      "调用 useEffect 处理副作用",
    );
  });

  it("表格竖线与分隔行被清掉", () => {
    const text = "| 字段 | 说明 |\n| --- | --- |\n| a | b |";
    expect(buildSearchSnippet(text, "字段")).toBe("字段 说明 a b");
  });

  it("命中词落在窗口内并补省略号", () => {
    const text = "开场".repeat(120) + "WebSocket 是双向协议" + "结尾".repeat(120);
    const snippet = buildSearchSnippet(text, "WebSocket", 60);
    expect(snippet).toContain("WebSocket");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(62);
  });

  it("中文命中词同样能定位", () => {
    const text = "前言".repeat(100) + "前端工程化实践" + "后记".repeat(100);
    const snippet = buildSearchSnippet(text, "前端", 50);
    expect(snippet).toContain("前端工程化");
  });

  it("没有命中时从开头截断", () => {
    const snippet = buildSearchSnippet("a".repeat(200), "zzz", 40);
    expect(snippet).toBe(`${"a".repeat(40)}…`);
  });

  it("纯代码切片的清洗结果为空串", () => {
    expect(buildSearchSnippet("```js\nconst a = 1;\n```", "const")).toBe("");
  });

  it("短文本原样返回，空文本返回空串", () => {
    expect(buildSearchSnippet("短文本", "短")).toBe("短文本");
    expect(buildSearchSnippet("", "x")).toBe("");
  });
});
