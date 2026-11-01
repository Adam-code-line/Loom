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
 * 跑法：npx tsx verify/theme-tokens.ts
 */
import { readFileSync } from "node:fs";

import { APP_TOKENS } from "../src/lib/theme/tokens";

let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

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

console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
