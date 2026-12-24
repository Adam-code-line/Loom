/**
 * 图谱图例与画布的一致性回归。
 *
 * 背景（2026-12-24 用户反馈）：左下角图例把「待生成主题 / 未归档」画成实心点，
 * 画布上却是虚线空心圆；还写了 `⇢` / `···` / `└─` 三个画布上**根本不存在**的
 * 字形（2D/3D 都没设 linkDirectionalArrowLength，细边实际是 `[2,2]` 虚线）。
 * 图例一旦和画布各写一份口径，这类漂移就会反复出现。
 *
 * 所以这里守三件事：
 *   1. 线宽 / 虚线集合 / 虚拟节点判定只有一份来源（`graph-constants.ts`），
 *      画布壳不再自带副本；
 *   2. 图例样本读的就是画布那份常量，不写死线型；
 *   3. 图例里不出现画布不画的字形，且每条边条目都是真实边类型；
 *   4. 图谱色板（`--graph-*`）两套模式都齐全，且每一档对画布底 ≥ 2.5:1
 *      ——这条是亮色下"节点发白看不见"那次反馈的护栏。
 *
 * 跑法：npx vitest run verify/wiki-graph-legend.test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { GraphLinkType, GraphNode } from "../src/lib/wiki/graph";
import { Color } from "three";

import {
  cssColor,
  DASHED_LINKS,
  isVirtualKind,
  LINK_WIDTH,
} from "../src/components/wiki/graph-constants";
import { APP_TOKENS } from "../src/lib/theme/tokens";

import { check } from "./_harness";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.join(here, "..", rel), "utf8");

const graphSrc = read("src/components/wiki/WikiGraph.tsx");
const graph2dSrc = read("src/components/wiki/WikiGraph2D.tsx");
const graph3dSrc = read("src/components/wiki/WikiGraph3D.tsx");

// ── 1. 虚拟节点判定只有一份来源 ──────────────────────────────
const VIRTUAL: GraphNode["kind"][] = ["pending", "unfiled"];
const ALL_KINDS: GraphNode["kind"][] = [
  "topic",
  "synthesis",
  "index",
  "doc",
  "draft",
  "pending",
  "unfiled",
];
check(
  "isVirtualKind 只把待生成主题 / 未归档判为虚拟节点",
  ALL_KINDS.every((kind) => isVirtualKind(kind) === VIRTUAL.includes(kind)),
  `实际：${ALL_KINDS.map((k) => `${k}=${isVirtualKind(k)}`).join(",")}`,
);
check(
  "虚线画法与虚拟节点判定不再由画布壳各写一份",
  !graph2dSrc.includes('kind === "pending" ||') &&
    !graph3dSrc.includes('kind === "pending" ||') &&
    graph2dSrc.includes("isVirtualKind") &&
    graph3dSrc.includes("isVirtualKind"),
  "2D / 3D 画布都应从 graph-constants 取 isVirtualKind",
);

// ── 2. 线宽与虚线集合只有一份来源 ────────────────────────────
check(
  "平面画布不再自带 LINK_WIDTH / 虚线集合副本",
  !graph2dSrc.includes("const LINK_WIDTH") && !graph2dSrc.includes("const DASHED"),
  "线宽与虚线集合应统一来自 graph-constants.ts",
);
check(
  "平面画布按共享的 DASHED_LINKS 决定虚线",
  graph2dSrc.includes("DASHED_LINKS.has"),
  "linkLineDash 必须读 DASHED_LINKS",
);
check(
  "图例样本读共享的线宽与虚线集合",
  graphSrc.includes("LINK_WIDTH[") && graphSrc.includes("DASHED_LINKS.has"),
  "图例与画布必须同一份口径",
);
check(
  "图例节点样本按真实形态渲染（虚拟节点用虚线圈）",
  graphSrc.includes("isVirtualKind(") &&
    graphSrc.includes("strokeDasharray"),
  "待生成主题 / 未归档在画布上是虚线空心圆，图例也必须如此",
);

// ── 3. 图例不写画布不画的字形 ────────────────────────────────
const PHANTOM_GLYPHS = ["⇢", "└─", "···"];
const found = PHANTOM_GLYPHS.filter((glyph) => graphSrc.includes(glyph));
check(
  "图例不再用画布上不存在的箭头 / 点线 / 分支号字形",
  found.length === 0,
  `仍出现：${found.join(" ")}`,
);

// ── 4. 图例每条边都是真实边类型 ──────────────────────────────
const declaredTypes = [...graphSrc.matchAll(/types: \[([^\]]+)\]/g)].flatMap((m) =>
  m[1]!
    .split(",")
    .map((part) => part.trim().replace(/^"|"$/g, ""))
    .filter(Boolean),
);
check(
  "图例声明的边类型都能在 LINK_WIDTH 里找到线宽",
  declaredTypes.length > 0 && declaredTypes.every((type) => type in LINK_WIDTH),
  `无法取到线宽的类型：${declaredTypes.filter((type) => !(type in LINK_WIDTH)).join(",")}`,
);
check(
  "图例声明的边类型覆盖全部虚线与实线两类线型",
  declaredTypes.some((type) => DASHED_LINKS.has(type as GraphLinkType)) &&
    declaredTypes.some((type) => !DASHED_LINKS.has(type as GraphLinkType)),
  `声明：${declaredTypes.join(",")}`,
);

// ── 5. 颜色字符串必须能被 three 解析（星系模式节点曾全是白点） ──
//
// 主题变量是空格分隔的 HSL 分量（`30 12% 47%`），浏览器与 canvas 都认，
// 但 three 的 Color 解析器只认逗号分隔——认不出时**静默回退成纯白**，
// 于是 3D 节点在明暗两种模式下都是白点（2026-12-24 排查确认）。
const SPACE_HSL = "30 12% 47%";
check(
  "cssColor 把空格分隔的 HSL 归一成逗号分隔",
  cssColor(SPACE_HSL) === "hsl(30, 12%, 47%)",
  `实际：${cssColor(SPACE_HSL)}`,
);
check(
  "three 能解析归一后的颜色（3D 节点不再是白点）",
  new Color(cssColor(SPACE_HSL)).getHexString() !== "ffffff",
  `three 解析成 #${new Color(cssColor(SPACE_HSL)).getHexString()}`,
);
check(
  "空格写法在 three 里确实会退化成白色（这条护栏针对的真实缺陷）",
  new Color(SPACE_HSL).getHexString() === "ffffff",
  `three 解析成 #${new Color(SPACE_HSL).getHexString()}`,
);
check(
  "hex / 空值原样通过，不被二次包装",
  cssColor("#94A3B8") === "#94A3B8" && cssColor("") === "#94A3B8",
  `${cssColor("#94A3B8")} / ${cssColor("")}`,
);

// ── 6. 图谱专用色板：两套模式都有，且对画布底留得住对比度 ──────
//
// 背景（2026-12-24 用户反馈）：亮色下文档/草稿节点与相似边用的是
// `--chart-4/5/grid`（66% / 84% / 91% 明度），对布面只有 2:1 ~ 1.1:1，
// 等于隐形。图谱改用 `--graph-*` 后，这里把"每一档都必须看得见"锁死。
const GRAPH_TOKENS = [
  "--graph-canvas",
  "--graph-node-topic",
  "--graph-node-index",
  "--graph-node-doc",
  "--graph-node-draft",
  "--graph-node-virtual",
  "--graph-node-outline",
  "--graph-edge-strong",
  "--graph-edge-flow",
  "--graph-edge-weak",
  "--graph-edge-faint",
  "--graph-label",
] as const;

/** 对画布底的最低对比度：节点是 3–10px 的小圆，2.5:1 是可读下限。 */
const MIN_CONTRAST = 2.5;

for (const mode of ["light", "dark"] as const) {
  const table = APP_TOKENS[mode];
  const missing = GRAPH_TOKENS.filter((key) => !table[key]);
  check(`${mode} 模式有完整的 --graph-* 变量`, missing.length === 0, missing.join(","));
}

const rotated = GRAPH_TOKENS.filter(
  (key) => APP_TOKENS.light[key] === APP_TOKENS.dark[key],
);
check(
  "图谱色板两套模式取值不同（真的翻转了）",
  rotated.length === 0,
  rotated.join(","),
);

/** HSL 三元组 → 相对亮度（WCAG）。 */
function relLum(triplet: string): number {
  const [h, s, l] = triplet.trim().split(/\s+/).map(parseFloat) as [number, number, number];
  const sat = s / 100;
  const lig = l / 100;
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r0, g0, b0] =
    hp < 1
      ? [c, x, 0]
      : hp < 2
        ? [x, c, 0]
        : hp < 3
          ? [0, c, x]
          : hp < 4
            ? [0, x, c]
            : hp < 5
              ? [x, 0, c]
              : [c, 0, x];
  const m = lig - c / 2;
  const chan = (v: number) => {
    const srgb = v + m;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(r0) + 0.7152 * chan(g0) + 0.0722 * chan(b0);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [relLum(a), relLum(b)].sort((p, q) => q - p) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

for (const mode of ["light", "dark"] as const) {
  const table = APP_TOKENS[mode];
  const canvas = table["--graph-canvas"]!;
  const weak = GRAPH_TOKENS.filter(
    (key) => key !== "--graph-canvas" && contrast(table[key]!, canvas) < MIN_CONTRAST,
  );
  check(
    `${mode} 模式下每个图谱色对画布底 ≥ ${MIN_CONTRAST}:1`,
    weak.length === 0,
    weak
      .map((key) => `${key} ${contrast(table[key]!, canvas).toFixed(2)}:1`)
      .join(" "),
  );
}
