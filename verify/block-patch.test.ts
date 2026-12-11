/**
 * 就地编辑回写的逻辑自检（纯函数，不需要浏览器 / 数据库）。
 *
 *   npx vitest run verify/block-patch.test.ts
 *
 * 覆盖：
 *   1. markdown 块改正文：只换那一段，前后空行与其它块不受影响
 *   2. chart 围栏改属性：JSON 重写、未知字段保留、块 id（偏移）保持稳定
 *   3. 不支持的围栏（```ts）不参与切分：整段仍是 markdown，回写不出错
 *   4. editableProps 取出的可编辑属性不含协议层字段
 *   5. 编辑表单：markdown 正文必须是多行，且只有 source 一个字段
 *   6. diffProps（docs/01-渲染与块管线/块编辑方案.md §4 闸②）：只保留真正改过的字段
 */
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { diffProps, editableProps, patchBlockContent } from "../src/lib/chat/block-patch";
import { MarkdownPayloadSchema } from "../src/lib/chat/blocks-schema";
import { getBlock } from "../src/lib/extensions/registry";
import { zodToFields } from "../src/lib/schema/inspector-fields";
import { ensureExtensions } from "../src/lib/extensions/loader";

import { check } from "./_harness";

ensureExtensions();

const CHART = {
  kind: "chart",
  id: "blk_chart_0",
  chartType: "bar",
  title: "旧标题",
  data: [
    { 季度: "Q1", 营收: 120 },
    { 季度: "Q2", 营收: 180 },
  ],
  xKey: "季度",
  yKeys: ["营收"],
  // 故意塞一个 schema 之外的字段：回写时不能被丢掉
  note: "来自 2026 年报",
} as const;

const src = `这是开头说明。

\`\`\`chart
${JSON.stringify(CHART, null, 2)}
\`\`\`

结尾说明。`;

// ── 1. 围栏块：改标题 ────────────────────────────────────────
const blocks = parseBlocks(src);
const chart = blocks.find((b) => b.kind === "chart");
check("原文解析出 chart 块", Boolean(chart), chart?.id);

const patchedTitle = patchBlockContent(src, chart!, { title: "新标题" });
const afterTitle = parseBlocks(patchedTitle);
const chart2 = afterTitle.find((b) => b.kind === "chart");

check(
  "改标题后重新解析得到新值",
  (chart2 as { title?: string })?.title === "新标题",
  (chart2 as { title?: string })?.title,
);
check(
  "前后文字原样保留",
  patchedTitle.includes("这是开头说明。") && patchedTitle.includes("结尾说明。"),
);
check("块 id（偏移）保持稳定", chart2?.id === chart!.id, `${chart!.id} → ${chart2?.id}`);
// 注意：Zod 解析会**丢掉** schema 之外的字段（z.object 默认 strip），
// 所以这里查的是重写后的原文里还在不在——回写本身必须保住它。
check(
  "schema 之外的字段写回原文时没被丢",
  patchedTitle.includes('"note": "来自 2026 年报"'),
);
check(
  "数据没被改动",
  JSON.stringify((chart2 as { data?: unknown })?.data) ===
    JSON.stringify(CHART.data),
);

// ── 2. markdown 块：改正文 ────────────────────────────────────
const tail = blocks.find(
  (b) => b.kind === "markdown" && b.source.includes("结尾说明"),
);
check("原文解析出末尾 markdown 块", Boolean(tail), tail?.id);

const patchedMd = patchBlockContent(src, tail!, { source: "改过的结尾。" });
check(
  "markdown 改完只剩新正文",
  patchedMd.includes("改过的结尾。") && !patchedMd.includes("结尾说明。"),
);
check("改 markdown 不动围栏", patchedMd.includes("```chart"));
check(
  "块与块之间的空行仍在",
  /```\n\n改过的结尾。/.test(patchedMd),
  JSON.stringify(patchedMd.slice(-40)),
);

// ── 3. 不支持的围栏（```ts）整体是 markdown ───────────────────
const tsSrc = "```ts\nconst a = 1;\n```\n\n正文说明";
const tsBlocks = parseBlocks(tsSrc);
check(
  "```ts 不切成富块，整体是 markdown",
  tsBlocks.length === 1 && tsBlocks[0].kind === "markdown",
);
const patchedTs = patchBlockContent(tsSrc, tsBlocks[0], { source: "改过的正文" });
check("不支持的围栏也能整段回写", patchedTs === "改过的正文", patchedTs);

// ── 4. 可编辑属性不含协议层字段 ───────────────────────────────
const props = editableProps(chart!) ?? {};
check(
  "chart 的可编辑属性不含 kind / id",
  !("kind" in props) && !("id" in props) && "chartType" in props,
  Object.keys(props).join(","),
);
check("pending / artifact 不可编辑", editableProps({ kind: "pending", id: "blk_pending_0", fenceKind: "chart", received: 3 } as never) === null);

// ── 5. 编辑表单：markdown 正文必须是多行，且只有 source 一个字段 ──
const mdFields = zodToFields(MarkdownPayloadSchema);
check(
  "markdown 正文渲染成 textarea（而不是单行输入）",
  mdFields.length === 1 && mdFields[0].kind === "textarea",
  mdFields.map((f) => `${f.key}:${f.kind}`).join(","),
);
const mdSpec = getBlock("markdown");
const mdSpecFields = mdSpec ? zodToFields(mdSpec.schema).map((f) => f.key) : [];
check(
  "markdown 区块的表单里没有 kind / id",
  mdSpecFields.length === 1 && mdSpecFields[0] === "source",
  mdSpecFields.join(","),
);

// ── 6. diffProps：幽灵默认值防线（docs/01-渲染与块管线/块编辑方案.md §4）────────
// 保存时只合并真正改过的字段。若这里回归（比如把没变的可选字段也写回），
// scene3d 的 scale/opacity 就会被表单占位值覆盖，块退化成源码。

check(
  "只保留变了的字段",
  JSON.stringify(diffProps(
    { title: "原图", color: "brand", scale: 2 },
    { title: "新图", color: "brand", scale: 3 },
  )) === JSON.stringify({ title: "新图", scale: 3 }),
);

check(
  "无改动返回空对象（面板据此直接关闭不写回）",
  Object.keys(diffProps({ a: 1, b: "x" }, { a: 1, b: "x" })).length === 0,
);

// 用户**真的在空字段里填了值**是真改动，必须写回。（没碰的字段根本不进
// diff：Panel 的 draft 从 editableProps(block) 拷贝而来，不含不存在的键。）
check(
  "原缺、草稿有 → 视为改动写回",
  JSON.stringify(diffProps({ width: 10 }, { width: 10, scale: 2 })) ===
    JSON.stringify({ scale: 2 }),
);

check(
  "原缺、草稿 undefined → 等价，不写回（undefined 与缺键同为 JSON null）",
  Object.keys(diffProps({ width: 10 }, { width: 10, scale: undefined })).length === 0,
);

check(
  "原有值被清空 → 是改动（写回 undefined，序列化时该键被删除）",
  (() => {
    const d = diffProps({ color: "brand" }, { color: undefined });
    return Object.keys(d).length === 1 && "color" in d;
  })(),
);

check(
  "嵌套对象/数组：内容变了才算变",
  (() => {
    const same = diffProps(
      { data: [{ a: 1 }, { a: 2 }] },
      { data: [{ a: 1 }, { a: 2 }] },
    );
    const changed = diffProps(
      { data: [{ a: 1 }, { a: 2 }] },
      { data: [{ a: 1 }, { a: 3 }] },
    );
    return (
      Object.keys(same).length === 0 &&
      JSON.stringify(changed) === JSON.stringify({ data: [{ a: 1 }, { a: 3 }] })
    );
  })(),
);
