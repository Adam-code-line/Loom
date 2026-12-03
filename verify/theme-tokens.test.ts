/**
 * 图表 / 画布配色回归。
 *
 * 背景（2026-11-01 修的 bug）：ChartBlock 直接引用 `NEUTRAL_HEX`（slate 色阶常量），
 * 深色模式下柱子是接近黑的深灰，压在近黑的卡片上基本看不见——
 * "颜色只有一处定义"这条规矩守住了，但"哪个灰必须跟着明暗模式翻转"没人守。
 *
 * 所以这里断言两件事：
 *   1. `--chart-*` 在 light / dark 两套表里都存在，且**值确实不同**（同值等于没翻转）；
 *   2. 渲染器里不再出现硬编码色值（既不能有 NEUTRAL_HEX，也不能有 #rrggbb）。
 *
 * 跑法：npx vitest run verify/theme-tokens.test.ts
 */
import { readFileSync } from "node:fs";

import { APP_TOKENS } from "../src/lib/theme/tokens";

import { check } from "./_harness";

const CHART_TOKENS = [
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
  "--chart-grid",
  "--chart-axis",
];

// ── 1. 两套模式都要有，且都带值 ────────────────────────────────
for (const mode of ["light", "dark"] as const) {
  const missing = CHART_TOKENS.filter((k) => !APP_TOKENS[mode][k]);
  check(`${mode} 模式有完整的 --chart-* 变量`, missing.length === 0, missing.join(","));
}

// ── 2. 深色必须真的"翻过来"，不能只是复制浅色那一份 ────────────
const notFlipped = CHART_TOKENS.filter(
  (k) => APP_TOKENS.light[k] === APP_TOKENS.dark[k],
);
check(
  "深色模式的图表色与浅色不同（真的翻转了）",
  notFlipped.length === 0,
  notFlipped.join(","),
);

// 深色下第一档必须比浅色下亮：浅色底 → 深灰柱子，深色底 → 浅灰柱子
const lum = (triplet: string) => parseFloat(triplet.split(/\s+/)[2]);
check(
  "深色下 --chart-1 比浅色下更亮（否则柱子会沉进背景）",
  lum(APP_TOKENS.dark["--chart-1"]) > lum(APP_TOKENS.light["--chart-1"]),
  `light=${APP_TOKENS.light["--chart-1"]} dark=${APP_TOKENS.dark["--chart-1"]}`,
);
check(
  "深色下 --chart-grid 比浅色下更暗（网格线不能反过来变亮）",
  lum(APP_TOKENS.dark["--chart-grid"]) < lum(APP_TOKENS.light["--chart-grid"]),
);

// ── 3. 渲染器不许再写死颜色 ────────────────────────────────────
for (const file of [
  "src/components/render/ChartBlock.tsx",
  "src/components/render/CanvasBlock.tsx",
]) {
  const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  check(`${file} 不再引用 NEUTRAL_HEX`, !src.includes("NEUTRAL_HEX"));
  // 允许出现在注释里的说明文字，所以只查真正的字面量写法（fill="#xxx"）。
  const hex = /fill="#[0-9a-fA-F]{3,8}"|stroke="#[0-9a-fA-F]{3,8}"/.exec(src);
  check(`${file} 不含硬编码 hex 颜色`, hex === null, hex?.[0] ?? "");
  check(`${file} 的颜色走 CSS 变量`, src.includes("var(--chart-"));
}

// ── 4. 织机设计基础（UI 优化与旧功能淘汰方案 P2）────────────────
// 织机三色：金线 / 经线 / 布纹线，两套模式都必须有值。
const WEAVE_TOKENS = ["--thread", "--warp", "--cloth-line"];
for (const mode of ["light", "dark"] as const) {
  const missing = WEAVE_TOKENS.filter((k) => !APP_TOKENS[mode][k]);
  check(`${mode} 模式有织机三色（金线/经线/布纹）`, missing.length === 0, missing.join(","));
}
check(
  "金线两套模式不同值（素麻上压深、夜织里发光）",
  APP_TOKENS.light["--thread"] !== APP_TOKENS.dark["--thread"],
);

// 字体接线三处缺一不可：layout 挂变量 → tailwind 字体栈引用 → globals body 消费。
const layoutSrc = readFileSync(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
check(
  "layout 用 next/font/local 自托管 Inter 变量字体（--font-inter）",
  layoutSrc.includes("inter-latin-var.woff2") &&
    layoutSrc.includes('variable: "--font-inter"') &&
    layoutSrc.includes("inter.variable"),
);
const twSrc = readFileSync(new URL("../tailwind.config.ts", import.meta.url), "utf8");
check(
  "Tailwind 字体栈首项是 var(--font-inter)（中文回退含雅黑）",
  /sans:\s*\[\s*"var\(--font-inter\)"/.test(twSrc) && twSrc.includes("Microsoft YaHei"),
);

const cssSrc = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
check(
  "globals body 字体栈消费 --font-inter",
  /font-family:\s*\n?\s*var\(--font-inter\)/.test(cssSrc),
);

// 织机工具与四个动效：定义存在，且全部进 reduced-motion 清单。
check(
  "织机工具（weave-field/cloth-surface/selvedge）已定义",
  ["weave-field", "cloth-surface", "selvedge"].every((c) => cssSrc.includes(`.${c} {`)),
);
check(
  "四个织机动效 keyframes 已定义",
  ["weft-in", "shuttle-sweep", "thread-draw", "stitch-pop"].every((k) =>
    cssSrc.includes(`@keyframes ${k}`),
  ),
);
check(
  "四个织机动效都在 prefers-reduced-motion 里关闭",
  ["weft-in", "shuttle-sweep", "thread-draw", "stitch-pop"].every((k) => {
    const reduced = [...cssSrc.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([^}]*)\}/g)]
      .map((m) => m[1])
      .join("\n");
    return reduced.includes(`.${k}`);
  }),
);