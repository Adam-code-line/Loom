/**
 * 版本 diff 与检索切词的自检（纯函数）。
 *
 *   npx vitest run verify/diff-search.test.ts
 *
 * 两块都是"看起来简单、错了很难发现"的代码：
 *   1. 行级 diff：增 / 删 / 改 / 移动，以及超大文档的降级
 *   2. 切词与 searchText：中文按词切、英文短词丢弃、标题加权、标签进索引
 */
import { check } from "./_harness";
import {
  MAX_LINES,
  collapseDiff,
  diffChangeCount,
  diffLines,
  diffStats,
  diffWords,
} from "../src/lib/documents/diff";
import { buildSearchText, tokenize, uniqueTokens } from "../src/lib/search/tokenize";

/* ------------------------------ diff ------------------------------ */

const same = diffLines("相同", "相同");
check(
  "内容相同：没有增删",
  same.every((line) => line.kind === "same") && diffStats(same).added === 0,
  JSON.stringify(same),
);

const changed = diffLines("a\nb\nc", "a\nB\nc");
check(
  "改一行 = 先删后增，其余行不动",
  changed.map((line) => `${line.kind}:${line.text}`).join("|") ===
    "same:a|del:b|add:B|same:c",
  changed.map((line) => `${line.kind}:${line.text}`).join("|"),
);
check(
  "统计：+1 / -1",
  diffStats(changed).added === 1 && diffStats(changed).removed === 1,
  JSON.stringify(diffStats(changed)),
);

const appended = diffLines("a\nb", "a\nb\nc");
check(
  "末尾新增一行",
  appended.filter((line) => line.kind === "add").map((line) => line.text).join(",") === "c",
  appended.map((line) => `${line.kind}:${line.text}`).join("|"),
);

const removed = diffLines("x\na", "a");
check(
  "开头删一行",
  removed.filter((line) => line.kind === "del").map((line) => line.text).join(",") === "x",
  removed.map((line) => `${line.kind}:${line.text}`).join("|"),
);

const moved = diffLines("a\nb\nc", "b\nc\na");
check(
  "行移动表现为删 + 增（LCS 不认\"移动\"，这是行级 diff 的固有语义）",
  diffStats(moved).added === 1 && diffStats(moved).removed === 1,
  JSON.stringify(diffStats(moved)),
);

check(
  "空 → 有内容：全是新增",
  diffLines("", "内容").every((line) => line.kind === "add"),
  JSON.stringify(diffLines("", "内容")),
);
check(
  "有内容 → 空：全是删除",
  diffLines("内容", "").every((line) => line.kind === "del"),
  JSON.stringify(diffLines("内容", "")),
);
check("两边都空：没有任何行", diffLines("", "").length === 0);

// 超大文档降级：给用户看一万行红绿没有意义，还会卡住浏览器。
const huge = Array.from({ length: MAX_LINES + 1 }, (_, i) => `line ${i}`).join("\n");
const degraded = diffLines(huge, `${huge}\nextra`);
check(
  "超过上限降级为整段替换（2 行）",
  degraded.length === 2 && degraded[0].kind === "del" && degraded[1].kind === "add",
  `${degraded.length} 行`,
);

/* ------------------- 折叠 / 词级（文档编辑器优化 §6.3） ------------------- */

const base = Array.from({ length: 30 }, (_, i) => `line ${i}`);
const edited = base.map((text, i) => (i === 15 ? "line fifteen" : text));
const longDiff = diffLines(base.join("\n"), edited.join("\n"));
const chunks = collapseDiff(longDiff, 2);
check(
  "未改动段折叠成 gap（改动附近保留 2 行上下文）",
  chunks.some((chunk) => chunk.type === "gap") &&
    chunks.filter((chunk) => chunk.type === "line").length <= 6,
  JSON.stringify(chunks.map((chunk) => (chunk.type === "gap" ? `gap:${chunk.to - chunk.from}` : chunk.kind))),
);
check(
  "改动计数只算非 same 行",
  diffChangeCount(longDiff) === 2,
  String(diffChangeCount(longDiff)),
);
check(
  "无改动时不产生 gap（不能把「没有差异」画成折叠）",
  collapseDiff(diffLines("同一行", "同一行"), 2).every((chunk) => chunk.type === "line"),
);

const words = diffWords("const total = a + b;", "const total = a - b;");
check(
  "词级 diff 两侧都能重建原文（不丢空格/字符）",
  words.before.map((segment) => segment.text).join("") === "const total = a + b;" &&
    words.after.map((segment) => segment.text).join("") === "const total = a - b;",
);
check(
  "词级 diff 标出增删词（+ / - 不是整行）",
  words.before.some((segment) => segment.kind === "del") &&
    words.after.some((segment) => segment.kind === "add"),
);

/* ------------------------------ 切词 ------------------------------ */

const zh = uniqueTokens("界面设计的取舍");
check("中文按词切（不再整句一个词）", zh.includes("设计"), zh.join(","));
check("单字被丢掉（\"的\"这种词几乎每篇都有）", !zh.includes("的"), zh.join(","));

const mixed = uniqueTokens("Markdown Renderer 与 chart 区块");
check("英文按连续段取", mixed.includes("markdown") && mixed.includes("renderer"), mixed.join(","));
check("单个字母不参与检索", !mixed.includes("a") && !mixed.includes("i"), mixed.join(","));

// 这条是踩过的坑：Segmenter 的词典里没有"复盘"，它会被切成"复""盘"两个单字，
// 然后被"单字丢弃"规则扔掉 —— 文档里明明写着"季度复盘"，搜"复盘"却搜不到。
// 修法是再补一遍 bigram（词 + bigram 双份）。
check(
  "词典外的中文词仍能被切出来（bigram 兜底）",
  uniqueTokens("季度复盘").includes("复盘"),
  uniqueTokens("季度复盘").join(","),
);

check("空串切出空数组", tokenize("").length === 0);
check(
  "标点不产生词",
  tokenize("—— ，。！").length === 0,
  tokenize("—— ，。！").join(","),
);

const searchText = buildSearchText({
  title: "季度复盘",
  content: "这季度把界面设计重做了一遍",
  tags: ["产品"],
});
check("searchText 用空格分隔", !searchText.includes("\n") && searchText.includes(" "), searchText);
check("正文的词进索引", searchText.includes("界面") || searchText.includes("设计"), searchText);
check("标签进索引", searchText.includes("产品"), searchText);
check(
  "标题词出现两次（ts_rank 靠词频加权；去重会把权重吃掉）",
  searchText.split(" ").filter((token) => token === "复盘").length === 2,
  searchText,
);
check(
  "同一标题词的重复不是无限增长",
  buildSearchText({ title: "复盘", content: "" }) === "复盘 复盘",
  buildSearchText({ title: "复盘", content: "" }),
);
