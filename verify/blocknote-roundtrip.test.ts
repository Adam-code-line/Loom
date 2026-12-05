// @vitest-environment jsdom
/**
 * BlockNote ↔ Loom 文档内容 往返回归（编辑器升级方案 P2 §7.3，P2 的命门）。
 *
 * 序列化三原则（src/lib/documents/blocknote-serialize.ts 头注释）在这里锁死：
 *   1. 围栏段逐字节保真——不过 remark，原文存 props.raw 原样取回；
 *   2. 纯 markdown 段：干净语料逐字节；已知规整形态（见下）断言内容不丢；
 *   3. 未编辑透传——fingerprint 对同一解析稳定，调用方据此决定透传原文。
 *
 * remark 序列化器的三种已知规整（记进语料，防将来悄悄变化）：
 *   - 无序列表符号统一成 `*`；- 引用续行变成 `>  `（两空格）；- 表格按列宽重排。
 */
import { describe, expect, it } from "vitest";

import {
  blockToFence,
  blocksFingerprint,
  bnBlocksToDoc,
  contentToBnBlocks,
  fencePayload,
  getDocEditor,
  LOOM_BLOCK_TYPE,
  splitDocSegments,
} from "../src/lib/documents/blocknote-serialize";

/** remark 往返逐字节保真的语料（方案 §7.3）。 */const LOSSLESS_CORPUS = [
  "# 标题一\n\n开场段落，中英混排 mixed with English。\n",
  "1. 有序一\n2. 有序二\n3. 有序三\n",
  "段落里有 [[双链页面]] 和 `inline code` 与 **加粗**。\n",
  "段落里有 [[页面|别名]] 与 [[页面#标题]]。\n",
  "```js\nconst a = 1;\nconst b = 2;\n```\n",
  "结尾段落。\n",
];

/** 只保证"内容不丢"的语料：这三类 remark 会规整格式（见文件头注释）。 */
const ROUNDTRIP_SAFE_CORPUS = [
  { md: "## 二级标题\n\n- 列表项 A\n- 列表项 B\n  - 嵌套项 B1\n", expect: ["列表项 A", "列表项 B", "嵌套项 B1"] },
  { md: "> 这是一段引用\n> 第二行\n", expect: ["这是一段引用", "第二行"] },
  { md: "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n", expect: ["A", "B", "1", "2", "3", "4"] },
];

const CHART_FENCE =
  '```chart\n{"chartType":"bar","data":[{"label":"一","value":1},{"label":"二","value":2}]}\n```';

/** 坏围栏：JSON 写坏——既有行为是 degraded 块，序列化层必须原样保留。 */
const BAD_FENCE = "```chart\n{ 这不是 JSON\n```";

describe("splitDocSegments", () => {
  it("纯 markdown 文档：单段且原文一致", () => {
    const segments = splitDocSegments("## 标题\n\n正文。\n");
    expect(segments).toHaveLength(1);
    expect(segments[0].type).toBe("md");
    expect(segments[0].text.trim()).toBe("## 标题\n\n正文。");
  });

  it("围栏与 markdown 混排：围栏原文逐字节、markdown 段不被吃掉", () => {
    const content = `## 复盘\n\n开场一段。\n\n${CHART_FENCE}\n\n结尾一段。`;
    const segments = splitDocSegments(content);
    const fences = segments.filter((s) => s.type === "fence");
    expect(fences).toHaveLength(1);
    expect(fences[0].text.trim()).toBe(CHART_FENCE);
    expect(fences[0].kind).toBe("chart");
    expect(segments.some((s) => s.type === "md" && s.text.includes("开场一段"))).toBe(true);
    expect(segments.some((s) => s.type === "md" && s.text.includes("结尾一段"))).toBe(true);
  });

  it("空文档：给一个空 md 段（编辑器要有东西可挂）", () => {
    expect(splitDocSegments("")).toEqual([{ type: "md", text: "" }]);
  });
});

describe("contentToBnBlocks → bnBlocksToDoc（往返）", () => {
  const editor = getDocEditor();

  it.each(LOSSLESS_CORPUS)("干净语料 remark 往返逐字节相等：%s", (md) => {
    const blocks = contentToBnBlocks(editor, md);
    const out = bnBlocksToDoc(editor, blocks);
    expect(out).toBe(md.replace(/[\r\n]+$/, ""));
  });

  it.each(ROUNDTRIP_SAFE_CORPUS)(
    "规整语料内容不丢（格式允许 remark 规整）：%s",
    ({ md, expect: fragments }) => {
      const out = bnBlocksToDoc(editor, contentToBnBlocks(editor, md));
      for (const fragment of fragments) expect(out).toContain(fragment);
    },
  );

  it("围栏段逐字节还原（合法 chart）", () => {
    const content = `## 复盘\n\n开场。\n\n${CHART_FENCE}\n\n结尾。`;
    const out = bnBlocksToDoc(editor, contentToBnBlocks(editor, content));
    expect(out).toContain(CHART_FENCE);
    expect(out).toContain("## 复盘");
    expect(out).toContain("结尾。");
  });

  it("坏围栏不丢：原样回到输出，看得见可修（方案 §7.3 硬验收）", () => {
    const content = `## 复盘\n\n${BAD_FENCE}\n\n结尾。`;
    const out = bnBlocksToDoc(editor, contentToBnBlocks(editor, content));
    expect(out).toContain(BAD_FENCE);
  });

  it("代码围栏语言不可识别时降级 text，不让编辑器抛错（Language \\ is not supported 回归）", () => {
    // 真实故障：AI 生成/粘贴的文档里出现 ```\ 与 ```prisma，BlockNote
    // 的 code block 对未知语言直接 throw，整页编辑器崩。解析前必须兜底。
    const content = [
      "```\\",
      "文档级：摘要 + 标签。",
      "```",
      "",
      "```prisma",
      "model Doc { id String }",
      "```",
      "",
      "```js",
      "const ok = true;",
      "```",
    ].join("\n");

    expect(() => contentToBnBlocks(editor, content)).not.toThrow();
    const out = bnBlocksToDoc(editor, contentToBnBlocks(editor, content));
    expect(out).toContain("```text");
    expect(out).toContain("文档级：摘要 + 标签。");
    expect(out).toContain("model Doc { id String }");
    // 认识的别名不改写（存储口径稳定）。
    expect(out).toContain("```js");
  });

  it("围栏装进 loomBlock 节点，kind/载荷上 props（渲染/齿轮要用）", () => {
    const blocks = contentToBnBlocks(editor, `前文。\n\n${CHART_FENCE}\n\n后文。`);
    const loom = blocks.find((b) => b.type === LOOM_BLOCK_TYPE);
    expect(loom).toBeTruthy();
    expect(String(loom!.props?.kind)).toBe("chart");
    expect(String(loom!.props?.raw)).toContain("```chart");
    const data = JSON.parse(String(loom!.props?.data));
    expect(data.chartType).toBe("bar");
    expect(data.data).toHaveLength(2);
  });

  it("编辑模拟：改一段文字后，围栏原文与其它段落仍都在（内容不丢）", () => {
    const content = `## 复盘\n\n开场。\n\n${CHART_FENCE}\n\n结尾。`;
    const blocks = contentToBnBlocks(editor, content);
    // 模拟用户把首段文字改掉（直接改节点文本最省事，等价于编辑器里输入）。
    const first = blocks[0] as unknown as { content: Array<{ text: string }> };
    if (first.content?.[0]) first.content[0].text = "开场改过了。";
    const out = bnBlocksToDoc(editor, blocks);
    expect(out).toContain("开场改过了。");
    expect(out).toContain(CHART_FENCE);
    expect(out).toContain("结尾。");
  });

  it("空文档：给一个空段落（编辑器可输入）", () => {
    const blocks = contentToBnBlocks(editor, "");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("paragraph");
  });

  it("fingerprint 对同一解析稳定（未编辑透传的判据）", () => {
    const content = `## 复盘\n\n开场。\n\n${CHART_FENCE}\n\n结尾。`;
    const a = blocksFingerprint(contentToBnBlocks(editor, content));
    const b = blocksFingerprint(contentToBnBlocks(editor, content));
    expect(a).toBe(b);
    // 自动生成的 id 不参与指纹：两次解析 id 不同但指纹相同。
    const idsA = JSON.stringify(contentToBnBlocks(editor, content).map((x) => x.id));
    const idsB = JSON.stringify(contentToBnBlocks(editor, content).map((x) => x.id));
    expect(idsA).not.toBe(idsB);
  });

  it("blockToFence：表单保存的载荷能重建围栏（blockToFence 的逆），且元字段不进围栏", () => {
    const fence = blockToFence({
      kind: "chart",
      id: "blk_chart_12",
      chartType: "bar",
      data: [{ v: 1 }],
    } as never);
    expect(fence.startsWith("```chart\n")).toBe(true);
    expect(fence.endsWith("\n```")).toBe(true);
    // 运行时 id 不该写进围栏（fencePayload 剥掉 kind/id，这里对称）。
    expect(fence).not.toContain("blk_chart_12");
    // 逆操作回到同一载荷——表单保存 → raw → 再解析，一圈不丢字段。
    expect(fencePayload(fence)).toEqual({ chartType: "bar", data: [{ v: 1 }] });
  });

  it("表单保存链路：raw 同步重建后序列化输出的是新配置（防数据消失回归）", () => {
    const content = `## 复盘\n\n${CHART_FENCE}`;
    const blocks = contentToBnBlocks(editor, content);
    const loom = blocks.find((b) => b.type === LOOM_BLOCK_TYPE)!;
    // 模拟 BlockEditPanel 保存：data 与 raw 一起 updateBlock（组件 onSave 的做法）。
    const next = { chartType: "line", data: [{ v: 9 }] } as unknown as Record<string, unknown>;
    (loom as unknown as { props: Record<string, unknown> }).props = {
      kind: "chart",
      data: JSON.stringify(next),
      raw: blockToFence({ kind: "chart", id: "x", ...next } as never),
    };
    const out = bnBlocksToDoc(editor, blocks);
    expect(out).toContain('"chartType": "line"');
    expect(out).not.toContain('"chartType": "bar"');
  });
});
