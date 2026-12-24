/**
 * P2 上下文注入自检（docs/03-文档系统与协作/上下文系统设计.md §5.1/§5.3）：纯逻辑，不需要 API Key。
 *
 *   npx vitest run verify/context-inject.test.ts
 *
 * 覆盖：
 *   1. L1 意图判定：文档意图命中、闲聊/代码/翻译被负向规则拦下
 *   2. L2 预算裁剪：预算内全给、超预算丢片段/丢文档、骨架行优先
 *   3. source 块协议：示例能解析成块（few-shot 底线）、schema 形状
 */
import { describe, expect, it } from "vitest";

import { decideContextIntent } from "../src/lib/chat/context-intent";
import { renderContextPack, PACK_HEADER, DOC_LINE_BUDGET, CITATION_QUOTE_CHARS, clipFullPage, type PackSource } from "../src/lib/retrieval/pack-render";
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { blockExampleJson } from "../src/lib/chat/block-examples";
import { ensureExtensions } from "../src/lib/extensions/loader";

ensureExtensions();

// ── 1. L1 意图判定 ──────────────────────────────────────────────
describe("decideContextIntent", () => {
  it("「聊聊今天要做的事」命中（§5.2 的目标场景）", () => {
    const d = decideContextIntent("聊聊今天要做的事");
    expect(d.search).toBe(true);
    expect(d.reason).toMatch(/^positive:(time|plan)$/);
  });

  it("文档意图：计划 / 总结 / 上次说的 / 我的笔记", () => {
    for (const text of ["帮我整理一下计划", "总结一下之前的讨论", "我上次说的方案进展如何", "我的笔记里有没有关于定价的"]) {
      expect(decideContextIntent(text).search, text).toBe(true);
    }
  });

  it("负向规则：代码 / 翻译 / 闲聊不查", () => {
    for (const text of ["写一个防抖函数", "把这段话翻译成英文", "你好", "帮我调试这个报错"]) {
      const d = decideContextIntent(text);
      expect(d.search, `${text} -> ${d.reason}`).toBe(false);
      expect(d.reason.startsWith("negative:"), text).toBe(true);
    }
  });

  it("混合句负向优先：「写个总结的代码」不查文档", () => {
    expect(decideContextIntent("写个总结的代码").search).toBe(false);
  });

  it("无命中默认不查（保守：不滥注入）", () => {
    expect(decideContextIntent("1+1等于几").search).toBe(false);
    expect(decideContextIntent("").search).toBe(false);
  });
});

// ── 2. L2 预算裁剪 ──────────────────────────────────────────────
function sourceOf(id: string, chunkLen: number, chunkCount = 2): PackSource {
  return {
    docId: id,
    title: `文档 ${id}`,
    docKind: "note",
    tags: ["测试"],
    summary: `${id} 的摘要文本`,
    chunks: Array.from({ length: chunkCount }, (_, i) => ({
      seq: i,
      text: `${id} 片段${i} `.padEnd(chunkLen, "内容"),
    })),
  };
}

describe("renderContextPack", () => {
  it("预算充足：全量注入，含溯源标记与片段", () => {
    const pack = renderContextPack([sourceOf("a", 50), sourceOf("b", 50)], 8000);
    expect(pack.text).toBeTruthy();
    expect(pack.docIds).toEqual(["a", "b"]);
    expect(pack.droppedChunks).toBe(0);
    expect(pack.droppedDocs).toBe(0);
    expect(pack.text).toContain("【用户上下文】");
    expect(pack.text).toContain("docId=a");
    expect(pack.text).toContain("《文档 a》");
    // A3：片段行带 seq，模型才可能把它抄进 source 块的 chunkSeq。
    expect(pack.text).toContain("片段[seq=0]：");
  });

  it("超预算：丢片段（droppedChunks > 0），骨架行仍在", () => {
    // 预算 = 头部 + 300：够放三篇骨架行（每篇约 40 字），不够再放多少片段
    // （每片段截到 220 字左右）——恰好落在"片段开始被丢"的区间。
    const pack = renderContextPack(
      [sourceOf("a", 1000), sourceOf("b", 1000), sourceOf("c", 1000)],
      PACK_HEADER.length + 300,
    );
    expect(pack.text).toBeTruthy();
    expect(pack.droppedChunks).toBeGreaterThan(0);
    // 骨架行（标题 + docId）保住——这是"骨架优先于片段"的契约。
    expect(pack.text).toContain("docId=");
    expect(pack.text).toContain("《文档 a》");
  });

  it("预算极端紧张：丢整篇文档（droppedDocs），且按相关度保队头", () => {
    // 预算 = 头部 + 70：只够第一篇的骨架行，第二篇起整篇丢弃。
    const pack = renderContextPack(
      [sourceOf("a", 50), sourceOf("b", 50), sourceOf("c", 50)],
      PACK_HEADER.length + 70,
    );
    expect(pack.docIds.length).toBeLessThan(3);
    expect(pack.droppedDocs).toBe(3 - pack.docIds.length);
    // 队头（相关度最高的）一定在。
    expect(pack.docIds[0]).toBe("a");
  });

  it("预算小到连头部都放不下：什么都不注（text=null）", () => {
    const pack = renderContextPack([sourceOf("a", 50)], 100);
    expect(pack.text).toBeNull();
    expect(pack.docIds).toEqual([]);
    expect(pack.droppedDocs).toBe(1);
  });

  it("超长片段截断到 DOC_LINE_BUDGET 而不是整段塞入", () => {
    const pack = renderContextPack([sourceOf("a", DOC_LINE_BUDGET + 400, 1)], 8000);
    expect(pack.text).toContain("…");
    // 截断后的片段行不超过骨架预算 + 头部。
    expect(pack.chars).toBeLessThan(8000);
  });

  it("编译知识标记：wiki=true 的骨架行带「编译知识」并排在 docKind 之前（智库 任务 0.2）", () => {
    const wiki = { ...sourceOf("w", 50), docKind: "synthesis", wiki: true };
    const raw = sourceOf("r", 50);
    const pack = renderContextPack([wiki, raw], 8000);
    expect(pack.text).toBeTruthy();
    const wikiLine = pack.text!.split("\n").find((l) => l.includes("《文档 w》"))!;
    expect(wikiLine).toContain("编译知识");
    // 「编译知识」在 meta 括号里的位置先于 docKind（模型靠它判断 level）。
    expect(wikiLine.indexOf("编译知识")).toBeLessThan(wikiLine.indexOf("synthesis"));
    // 原始文档不带标记。
    const rawLine = pack.text!.split("\n").find((l) => l.includes("《文档 r》"))!;
    expect(rawLine).not.toContain("编译知识");
  });

  it("包头声明 level 填写规则（模型抄得对的依据）", () => {
    expect(PACK_HEADER).toContain("level 填 wiki");
    expect(PACK_HEADER).toContain("编译知识");
  });

  it("P2-1 top1 编译页整页注入：优先全文，不再拼片段", () => {
    const full = "## 结论\n分层定价更适合当前规模。\n\n## 依据\n- [doc_1] 成本结构\n";
    const wiki = { ...sourceOf("w", 50), docKind: "synthesis", wiki: true, full };
    const pack = renderContextPack([wiki], 8000);
    expect(pack.text).toContain("全文：");
    expect(pack.text).toContain("分层定价更适合当前规模");
    expect(pack.text).not.toContain("片段[seq=");
    expect(pack.docIds).toEqual(["w"]);
  });

  it("P2-1 未标记 full 的编译页仍走片段（未命中回归）", () => {
    const wiki = { ...sourceOf("w", 50), docKind: "synthesis", wiki: true };
    const pack = renderContextPack([wiki], 8000);
    expect(pack.text).toContain("片段[seq=");
    expect(pack.text).not.toContain("全文：");
  });

  it("clipFullPage：优先保留结论整节，超长时带截断标记", () => {
    const content =
      "导语一段。\n\n## 结论\n结论全文必须保留。\n\n## 依据\n很长的依据\n\n## 相关主题\n[[甲]]\n";
    const clipped = clipFullPage(content, 40);
    expect(clipped).toContain("结论全文必须保留");
    expect(clipped.length).toBeLessThanOrEqual(40);
    expect(clipped).toContain("已截断");
    // 预算充足时原样返回，不画蛇添足。
    expect(clipFullPage(content, 8000)).toBe(content);
  });
});

// ── 2b. 引用到片段（A3）──────────────────────────────────────────
describe("citations（A3）", () => {
  it("每篇引用带 docId/标题/wiki，refs 给出实际进入正文的片段 seq 与摘录", () => {
    const pack = renderContextPack([sourceOf("a", 50), sourceOf("b", 50)], 8000);
    expect(pack.citations.map((item) => item.docId)).toEqual(["a", "b"]);
    const first = pack.citations[0];
    expect(first.chunks).toBe(2);
    expect(first.refs.map((ref) => ref.seq)).toEqual([0, 1]);
    expect(first.refs[0].quote).toContain("a 片段0");
    expect(first.wiki).toBe(false);
  });

  it("被预算裁掉的片段不进入 refs（引用不能指向没注入的段落）", () => {
    // 三篇各 1000 字的片段，预算只够骨架与很少片段 → 必然有 droppedChunks。
    const pack = renderContextPack(
      [sourceOf("a", 1000, 2), sourceOf("b", 1000, 2)],
      PACK_HEADER.length + 400,
    );
    expect(pack.droppedChunks).toBeGreaterThan(0);
    const injected = pack.citations.reduce((sum, item) => sum + item.refs.length, 0);
    expect(injected).toBeLessThan(pack.citations.reduce((sum, item) => sum + item.chunks, 0));
  });

  it("整页编译页不产生片段 refs，但仍如实标注附带的片段数", () => {
    const full = "## 结论\n分层定价更适合当前规模。\n";
    const wiki = { ...sourceOf("w", 50), docKind: "synthesis", wiki: true, full };
    const pack = renderContextPack([wiki], 8000);
    expect(pack.citations[0].wiki).toBe(true);
    expect(pack.citations[0].refs).toEqual([]);
    expect(pack.citations[0].chunks).toBe(2);
  });

  it("摘录折叠空白并截断（引用卡片不是正文）", () => {
    const long = { ...sourceOf("c", 50), chunks: [{ seq: 3, text: `${"很长".repeat(200)}` }] };
    const pack = renderContextPack([long], 8000);
    const quote = pack.citations[0].refs[0].quote;
    expect(quote.endsWith("…")).toBe(true);
    expect(quote.length).toBeLessThanOrEqual(CITATION_QUOTE_CHARS + 1);
    expect(quote).not.toContain("\n");
  });
});

// ── 3. source 块协议 ────────────────────────────────────────────
describe("source 块", () => {
  it("注册表的 example 能解析成 source 块（few-shot 底线）", () => {
    const json = blockExampleJson("source");
    expect(json).toBeTruthy();
    const blocks = parseBlocks(`\`\`\`source\n${json}\n\`\`\``);
    expect(blocks.length).toBe(1);
    expect(blocks[0].kind).toBe("source");
  });

  it("手写负载（带 kind/id）能解析且带溯源字段", () => {
    const blocks = parseBlocks(
      '```source\n{"kind":"source","id":"s1","title":"Q3 规划","docId":"doc_x7k2m9"}\n```',
    );
    expect(blocks.length).toBe(1);
    expect(blocks[0].kind).toBe("source");
    const b = blocks[0] as unknown as Record<string, unknown>;
    expect(b.title).toBe("Q3 规划");
    expect(b.docId).toBe("doc_x7k2m9");
  });

  it("缺 docId 的负载校验失败，降级成 markdown（不产出坏 source 块）", () => {
    const blocks = parseBlocks('```source\n{"kind":"source","id":"s1","title":"只有标题"}\n```');
    expect(blocks.some((b) => b.kind === "source")).toBe(false);
  });

  it("level 字段：可省略（旧消息兼容），填 wiki 能解析、乱填被拒（智库 任务 0.2）", () => {
    // 旧消息里的 source 块没有 level——必须保持可解析。
    const without = parseBlocks(
      '```source\n{"kind":"source","id":"s1","title":"Q3 规划","docId":"d1"}\n```',
    );
    expect(without.some((b) => b.kind === "source")).toBe(true);

    const withWiki = parseBlocks(
      '```source\n{"kind":"source","id":"s2","title":"定价策略","docId":"d2","level":"wiki"}\n```',
    );
    expect(withWiki.some((b) => b.kind === "source")).toBe(true);
    expect((withWiki.find((b) => b.kind === "source") as unknown as Record<string, unknown>).level).toBe("wiki");

    const invalid = parseBlocks(
      '```source\n{"kind":"source","id":"s3","title":"x","docId":"d3","level":"page"}\n```',
    );
    expect(invalid.some((b) => b.kind === "source")).toBe(false);
  });

  it("chunkSeq（A3）：可省略、可填非负整数，负数/小数被拒", () => {
    const without = parseBlocks(
      '```source\n{"kind":"source","id":"s1","title":"Q3 规划","docId":"d1"}\n```',
    );
    expect(without.some((b) => b.kind === "source")).toBe(true);

    const withChunk = parseBlocks(
      '```source\n{"kind":"source","id":"s2","title":"Q3 规划","docId":"d1","chunkSeq":2}\n```',
    );
    const block = withChunk.find((b) => b.kind === "source") as unknown as Record<string, unknown>;
    expect(block.chunkSeq).toBe(2);

    for (const value of ["-1", "1.5"]) {
      const bad = parseBlocks(
        `\`\`\`source\n{"kind":"source","id":"s3","title":"x","docId":"d1","chunkSeq":${value}}\n\`\`\``,
      );
      expect(bad.some((b) => b.kind === "source"), value).toBe(false);
    }
  });
});
