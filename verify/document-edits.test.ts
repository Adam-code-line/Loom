/**
 * 文档的结构编辑自检（纯函数，不需要数据库 / 浏览器）。
 *
 *   npx vitest run verify/document-edits.test.ts
 *
 * 守的是"删一块 / 挪一块 / 加一块"之后原文变成什么样：
 *   1. 规整过的文档 serializeBlocks 是恒等（不动一个字）
 *   2. 删中间 / 首 / 尾块，剩下的逐字不变，块间不留双空行
 *   3. 上移 / 下移；到边界原样返回（不吞块）
 *   4. 未知字段（chart 的 note）、坏围栏所在的整段文字都不丢
 *   5. 插入菜单里的每个块的骨架都能解析成"真块"，不会一插进去就退化成源码
 */
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import {
  appendBlock,
  blockIndex,
  deleteBlock,
  insertableBlocks,
  insertBlockAfter,
  moveBlock,
  moveBlockTo,
  serializeBlocks,
  starterMarkdown,
} from "../src/lib/documents/serialize";
import { ensureExtensions } from "../src/lib/extensions/loader";

import { check } from "./_harness";

ensureExtensions();

const CHART = `\`\`\`chart
{"kind":"chart","id":"c1","chartType":"bar","title":"营收","data":[{"季度":"Q1","营收":120}],"xKey":"季度","yKeys":["营收"],"note":"模型后来加的字段"}
\`\`\``;

const DOC = `## 复盘

开场一段。

${CHART}

结尾一段。`;

const IDS = parseBlocks(DOC).map((block) => block.id);
const [MD0, CHART_ID, MD1] = IDS;

check("样例文档是 3 块（markdown / chart / markdown）", IDS.length === 3, IDS.join(", "));

/* ------------------------- 1. 恒等与规整 ------------------------- */

check(
  "已经规整过的文档，serializeBlocks 不改一个字",
  serializeBlocks(DOC) === DOC,
  serializeBlocks(DOC).slice(0, 30),
);

// 只有**块之间**的多余空行会被收掉；一段 markdown 内部的排版属于它自己，不碰。
const MESSY = `## 复盘\n\n开场一段。\n\n\n\n${CHART}\n\n\n\n结尾一段。\n\n\n`;
check(
  "块之间的多余空行被收成一个",
  serializeBlocks(MESSY) === DOC,
  serializeBlocks(MESSY).slice(0, 30),
);
check(
  "一段 markdown 内部的多个空行原样保留（那是正文排版，不是块间距）",
  serializeBlocks("a\n\n\n\nb") === "a\n\n\n\nb",
  JSON.stringify(serializeBlocks("a\n\n\n\nb")),
);

check("空文档 serialze 出空串", serializeBlocks("") === "" && serializeBlocks("\n\n") === "");

/* ------------------------- 2. 删除 ------------------------- */

check(
  "删除中间块：前后两块原样，中间不留双空行",
  deleteBlock(DOC, CHART_ID) === `## 复盘\n\n开场一段。\n\n结尾一段。`,
  deleteBlock(DOC, CHART_ID).replace(/\n/g, "\\n"),
);

check(
  "删除首块：剩下的从原文的第二块开始",
  deleteBlock(DOC, MD0) === `${CHART}\n\n结尾一段。`,
  deleteBlock(DOC, MD0).slice(0, 20),
);

check(
  "删除尾块：文档以 chart 结尾，没有拖尾空行",
  deleteBlock(DOC, MD1) === `## 复盘\n\n开场一段。\n\n${CHART}`,
  deleteBlock(DOC, MD1).slice(-20),
);

check(
  "删一个不存在的块：原样返回（宁可不动，也不要改坏整篇）",
  deleteBlock(DOC, "blk_chart_99999") === DOC,
);

check("删掉唯一一块 → 空文档", deleteBlock("只有一段话", parseBlocks("只有一段话")[0].id) === "");

/* ------------------------- 3. 移动 ------------------------- */

check(
  "下移首块：chart 排到最前",
  moveBlock(DOC, MD0, 1) === `${CHART}\n\n## 复盘\n\n开场一段。\n\n结尾一段。`,
  moveBlock(DOC, MD0, 1).slice(0, 24),
);

check(
  "上移尾块：结尾段落跑到 chart 前面",
  moveBlock(DOC, MD1, -1) === `## 复盘\n\n开场一段。\n\n结尾一段。\n\n${CHART}`,
  moveBlock(DOC, MD1, -1).slice(-20),
);

check("首块上移是边界，原样返回", moveBlock(DOC, MD0, -1) === DOC);
check("尾块下移是边界，原样返回", moveBlock(DOC, MD1, 1) === DOC);

/* 拖拽排序的落点（编辑器升级方案 P1 §6.2）：moveBlockTo 的 to 是
   "移除自身之前"的目标下标——从前往后拖要扣掉自身占位，否则偏一格。 */
check(
  "拖到末尾（to=块数，最后一块的 after）：chart 移到结尾",
  moveBlockTo(DOC, CHART_ID, 3) === `## 复盘\n\n开场一段。\n\n结尾一段。\n\n${CHART}`,
);
check(
  "拖到开头（to=0）：结尾段移到最前",
  moveBlockTo(DOC, MD1, 0) === `结尾一段。\n\n## 复盘\n\n开场一段。\n\n${CHART}`,
);
check("原地（to=自身下标）原样返回", moveBlockTo(DOC, CHART_ID, 1) === DOC);
check("原地（to=自身+1，即下一块的 before）原样返回", moveBlockTo(DOC, CHART_ID, 2) === DOC);
check("越界（to>块数 或 to<0）原样返回", moveBlockTo(DOC, CHART_ID, 9) === DOC && moveBlockTo(DOC, CHART_ID, -1) === DOC);
check("找不到块 id 原样返回", moveBlockTo(DOC, "nope", 0) === DOC);

// 移动会让两段 markdown 变成相邻 —— 它们之间没有围栏分隔，解析时就是**一块**。
// 这不是丢内容（下面同时守着），而是"markdown 段在文档里本来就没有身份"。
const moved = moveBlock(DOC, MD0, 1);
check(
  "移动后相邻的两段 markdown 合并成一块：3 块变 2 块，文字一个不少",
  parseBlocks(moved).length === 2 &&
    moved.includes("## 复盘") &&
    moved.includes("开场一段。") &&
    moved.includes("结尾一段。"),
  `${parseBlocks(moved).length} 块：${parseBlocks(moved).map((block) => block.kind).join(",")}`,
);

/* ------------------- 4. 未知字段 / 坏围栏不丢 ------------------- */

check(
  "移动后 chart 的未知字段（note）仍在原文里",
  moveBlock(DOC, MD0, 1).includes(`"note":"模型后来加的字段"`),
);

const WITH_BROKEN = `前文

\`\`\`ts
const a = 1;
\`\`\`

${CHART}`;

const brokenIds = parseBlocks(WITH_BROKEN).map((block) => block.id);
check(
  "不支持的围栏（```ts）不单独成块：整段仍是一块 markdown",
  brokenIds.length === 2,
  brokenIds.join(", "),
);

check(
  "移动 chart 时，坏围栏整段作为 markdown 一起被搬动，不会被切开",
  moveBlock(WITH_BROKEN, parseBlocks(WITH_BROKEN)[1].id, -1) ===
    `${CHART}\n\n前文\n\n\`\`\`ts\nconst a = 1;\n\`\`\``,
  moveBlock(WITH_BROKEN, parseBlocks(WITH_BROKEN)[1].id, -1).replace(/\n/g, "\\n").slice(0, 60),
);

/* ------------------------- 5. 插入 ------------------------- */

check(
  "appendBlock 在末尾追加，与前文一个空行",
  appendBlock("开头", "新的一段") === "开头\n\n新的一段",
  appendBlock("开头", "新的一段").replace(/\n/g, "\\n"),
);

check("appendBlock 到空文档", appendBlock("", "第一段") === "第一段");

check(
  "insertBlockAfter 插在目标块之后（不是末尾）",
  insertBlockAfter(DOC, MD0, "插在中间的话") ===
    `## 复盘\n\n开场一段。\n\n插在中间的话\n\n${CHART}\n\n结尾一段。`,
  insertBlockAfter(DOC, MD0, "插在中间的话").replace(/\n/g, "\\n").slice(0, 60),
);

check(
  "insertBlockAfter 找不到目标块时退化为追加",
  insertBlockAfter(DOC, "blk_md_99999", "新的话").endsWith("新的话"),
);

/* ------------------- 6. 插入菜单的骨架必须可渲染 ------------------- */

const entries = insertableBlocks();
const kinds = entries.map((entry) => entry.kind);

check(
  "插入菜单含 markdown / chart / table / canvas / form / component / scene3d",
  ["markdown", "chart", "table", "canvas", "form", "component", "scene3d"].every((kind) =>
    kinds.includes(kind),
  ),
  kinds.join(", "),
);

check("插入菜单不含 artifact（整页提案不进稿子）", !kinds.includes("artifact"), kinds.join(", "));

// listBlocks() 里还有 hero / features 这类页面积木：它们不是围栏 kind，
// 插进正文只会变成一段裸露 JSON 的 markdown。菜单必须只认真围栏块。
check(
  "插入菜单不含页面积木（hero / features / text …）",
  !kinds.includes("hero") && !kinds.includes("features") && !kinds.includes("text"),
  kinds.join(", "),
);

for (const entry of entries) {
  const parsed = parseBlocks(entry.markdown);
  check(
    `插入「${entry.label}」的骨架能被解析成真块（不是退化成源码）`,
    parsed.length === 1 && parsed[0].kind === entry.kind,
    `${parsed.length} 块 / ${parsed.map((block) => block.kind).join(",")}`,
  );
}

check(
  "starterMarkdown 对未注册的 kind 返回 null（菜单据此不显示它）",
  starterMarkdown("not-a-kind") === null,
);

/* ------------------------- 7. 下标定位 ------------------------- */

check("blockIndex 给出块在文档里的下标", blockIndex(DOC, MD0) === 0 && blockIndex(DOC, CHART_ID) === 1 && blockIndex(DOC, MD1) === 2);
check("blockIndex 找不到时返回 -1", blockIndex(DOC, "blk_md_99999") === -1);
