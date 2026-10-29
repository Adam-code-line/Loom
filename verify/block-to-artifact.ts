/**
 * 验证「对话块 → 工件」的折算逻辑（pnpm 里没挂脚本，直接 npx tsx 跑）。
 *
 * 检查：
 *   1. text / chart 已注册为可插入页面的区块（category === "layout"）
 *   2. markdown 块 → text 区块；chart 块 → chart 区块（props 不含协议层字段）
 *   3. 整条消息 → 工件：文字与图表按原顺序拼起来
 *   4. 图形块在页面里被限制在对话阅读宽度内（不被拉伸铺满）
 */

import type { ReactElement } from "react";

import { ensureExtensions } from "../src/lib/extensions/loader";
import { getBlock } from "../src/lib/extensions/registry";
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { zodToFields } from "../src/lib/schema/inspector-fields";
import {
  draftFromBlock,
  draftFromBlocks,
} from "../src/lib/artifacts/promote";

ensureExtensions();

let failed = 0;
function check(label: string, ok: boolean, extra = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? `  ${extra}` : ""}`);
}

// ── 1. 区块可用性 ──────────────────────────────────────────────
const textSpec = getBlock("text");
const chartSpec = getBlock("chart");
check("text 已注册且是 layout 区块", textSpec?.category === "layout", textSpec?.label);
check("chart 已注册且是 layout 区块", chartSpec?.category === "layout", chartSpec?.label);
// 用检视器同一套 zodToFields 反推字段，确认 kind / id 不会出现在表单里
const chartFields = chartSpec ? zodToFields(chartSpec.schema).map((f) => f.key) : [];
check(
  "chart 的检视器字段不含协议层字段",
  !chartFields.includes("kind") && !chartFields.includes("id"),
  chartFields.join(","),
);

// ── 2. 单块折算 ────────────────────────────────────────────────
const md = parseBlocks("## 结论\n一季度增长 **50%**。")[0];
const mdDraft = draftFromBlock(md);
check(
  "markdown → text 区块",
  mdDraft?.blocks?.[0]?.kind === "text" &&
    Boolean(
      (mdDraft?.blocks?.[0]?.props as { source?: string }).source?.includes(
        "一季度",
      ),
    ),
  JSON.stringify(mdDraft?.blocks?.[0]?.props).slice(0, 60),
);
check("工件名取正文第一行", mdDraft?.name === "结论", String(mdDraft?.name));

const chartSrc =
  '```chart\n{"kind":"chart","id":"c1","chartType":"bar","title":"季度营收","data":[{"季度":"Q1","营收":120}],"xKey":"季度","yKeys":["营收"]}\n```';
const chart = parseBlocks(chartSrc)[0];
const chartDraft = draftFromBlock(chart);
const chartProps = chartDraft?.blocks?.[0]?.props as Record<string, unknown> | undefined;
check("chart → chart 区块", chartDraft?.blocks?.[0]?.kind === "chart");
check(
  "chart props 剔掉了 kind / id",
  !!chartProps && !("kind" in chartProps) && !("id" in chartProps) && chartProps.chartType === "bar",
  Object.keys(chartProps ?? {}).join(","),
);
check("工件名取图表标题", chartDraft?.name === "季度营收", String(chartDraft?.name));

// ── 3. 整条消息 → 工件 ────────────────────────────────────────
const message = `这是一段分析：\n${chartSrc}\n\n补充说明在这里。`;
const blocks = parseBlocks(message);
const pageDraft = draftFromBlocks(blocks);
check(
  "整条消息 → [text, chart, text]",
  pageDraft?.blocks?.map((n) => n.kind).join(",") === "text,chart,text",
  pageDraft?.blocks?.map((n) => n.kind).join(","),
);

// ── 4. 图形块在页面里不被拉伸铺满 ─────────────────────────────
// 直接看 Registry 的 render 产物：外层应是限制了宽度并居中的容器
const chartEl = chartSpec?.render({
  payload: { chartType: "bar", data: [{ a: 1 }], xKey: "a", yKeys: ["a"] },
}) as ReactElement<{ className?: string }> | null;
const frameClass = String(chartEl?.props?.className ?? "");
check(
  "页面里的图表被限制在对话阅读宽度内",
  chartEl?.type === "div" &&
    frameClass.includes("mx-auto") &&
    frameClass.includes("max-w-[40rem]"),
  frameClass,
);

console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
