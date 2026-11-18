import { readFileSync } from "node:fs";

import { check } from "./_harness";

/* 块偏好层（块个性化定制方案 §3/§4/§5.1，期④） */

import { PALETTE_TOKEN_HEX, paletteHexFromIds } from "../src/lib/theme/tokens";
import { SCENE3D_PALETTE, resolveScene3dColor } from "../src/lib/theme/scene3d";
import {
  PREF_FIELDS,
  applyBlockDefaults,
  blockPrefsPromptSection,
  parseBlockKindPref,
} from "../src/lib/preferences/block-defaults";

/* ── 词汇表（§3 规矩 3：只收 token）── */
check(
  "PALETTE_TOKEN_HEX 只由 brand/neutral 两族组成（不新增色值）",
  Object.keys(PALETTE_TOKEN_HEX).every((k) => k.startsWith("brand-") || k.startsWith("neutral-")) &&
    Boolean(PALETTE_TOKEN_HEX["brand-600"]) &&
    Boolean(PALETTE_TOKEN_HEX["neutral-300"]),
);
check(
  "scene3d 具名色板与词汇表同名同值（提示词教模型写的名字渲染端必然可解析）",
  Object.entries(PALETTE_TOKEN_HEX).every(
    ([k, hex]) => !k.startsWith("brand-") || SCENE3D_PALETTE[k] === hex,
  ),
);
check(
  "paletteHexFromIds：非法条目滤掉、全非法/非数组返回 null",
  JSON.stringify(paletteHexFromIds(["brand-600", "nonsense", "neutral-300"])) ===
    JSON.stringify([PALETTE_TOKEN_HEX["brand-600"], PALETTE_TOKEN_HEX["neutral-300"]]) &&
    paletteHexFromIds(["nonsense"]) === null &&
    paletteHexFromIds("brand-600") === null,
);

/* ── parseBlockKindPref：偏好体是用户档数据，读进来必须先验证 ── */
check(
  "非对象/null/空壳 → null（降级走内置默认）",
  parseBlockKindPref(null) === null &&
    parseBlockKindPref("x") === null &&
    parseBlockKindPref([]) === null &&
    parseBlockKindPref({}) === null,
);
check(
  "palette 截 8 色、structural 截 200 字、enabled 只收 boolean",
  parseBlockKindPref({ palette: Array(20).fill("brand-600") })!.palette!.length === 8 &&
    parseBlockKindPref({ structural: "x".repeat(500) })!.structural!.length === 200 &&
    parseBlockKindPref({ palette: ["brand-600"], enabled: "yes" })!.enabled === undefined,
);

/* ── applyBlockDefaults：fill-missing 是硬规矩（§3 规矩 2）── */
const chartDefaults = { chartType: "bar", xKey: "month", yKeys: ["revenue"] };
const blockProps = { chartType: "line", data: [{ month: "Q1" }] };
const merged = applyBlockDefaults("chart", blockProps, parseBlockKindPref({ defaults: chartDefaults }));
check(
  "fill-missing：已有值（含手动编辑）不动，缺的才补",
  merged.chartType === "line" && merged.xKey === "month" && merged.yKeys !== undefined,
);
check(
  "title/data/坐标类永不进偏好（字段面白名单）",
  !PREF_FIELDS.chart.includes("title") &&
    !PREF_FIELDS.chart.includes("data") &&
    PREF_FIELDS.canvas.length === 0 &&
    PREF_FIELDS.scene3d.length === 0,
);
check(
  "enabled=false / 无偏好 → 原样返回（同一引用，零拷贝）",
  applyBlockDefaults("chart", blockProps, parseBlockKindPref({ enabled: false, defaults: chartDefaults })) === blockProps &&
    applyBlockDefaults("chart", blockProps, null) === blockProps,
);

/* ── scene3d 取色解析点：用户色板只接管回落分支（显式意图优先）── */
check(
  "具名色/hex 永远优先（fill-missing）",
  resolveScene3dColor("brand", 0, ["#123456"]) === SCENE3D_PALETTE["brand"] &&
    resolveScene3dColor("#ABCDEF", 0, ["#123456"]) === "#ABCDEF",
);
check(
  "未指定颜色走用户色板（循环取用），没给走内置系列",
  resolveScene3dColor(undefined, 0, ["#111111", "#222222"]) === "#111111" &&
    resolveScene3dColor(undefined, 2, ["#111111", "#222222"]) === "#111111" &&
    resolveScene3dColor(undefined, 0) === SCENE3D_PALETTE["neutral-500"],
);

/* ── 提示注入（§4.2 软引导 + 预算封顶）── */
const section = blockPrefsPromptSection({
  "block:chart": { defaults: chartDefaults },
  "block:scene3d": { palette: ["brand-600", "neutral-300"], structural: "家具密度低" },
  "block:canvas": { palette: ["brand-600"], enabled: false },
  appearance: { palette: "violet" },
})!;
check(
  "enabled 的 kind 进、disabled 的不进、非 block scope 不进",
  section.includes("chart") &&
    section.includes("brand-600") &&
    section.includes("家具密度低") &&
    !section.includes("画布") &&
    !section.includes("violet"),
);
check(
  "scene3d 色板写 token 名（模型词汇表）、chart 写 defaults、整节预算封顶",
  section.includes("chartType=bar") &&
    section.includes("色板 [brand-600, neutral-300]") &&
    section.length <= 900,
);
const longStructural = blockPrefsPromptSection({ "block:canvas": { structural: "长".repeat(500) } })!;
check(
  "structural 超长截断",
  longStructural.includes("长".repeat(80)) && !longStructural.includes("长".repeat(81)),
);
check(
  "无有效偏好 → null（提示词保持原样）",
  blockPrefsPromptSection({}) === null &&
    blockPrefsPromptSection({ "block:chart": { enabled: false } }) === null,
);

/* ── 接线：三渲染器 + 编辑面板 + 提示组装 ── */
const chartSrc = readFileSync("src/components/render/ChartBlock.tsx", "utf8");
check(
  "ChartBlock：selector 订阅 + applyBlockDefaults 合并 + 色板接管系列色",
  chartSrc.includes('usePref(blockPrefScope("chart"))') &&
    chartSrc.includes('applyBlockDefaults("chart"') &&
    chartSrc.includes("seriesColor(ki, palette)"),
);
const canvasSrc = readFileSync("src/components/render/CanvasBlock.tsx", "utf8");
check(
  "CanvasBlock：色板接管 fallback 色（fb.fill/fb.stroke），显式色优先",
  canvasSrc.includes('usePref(blockPrefScope("canvas"))') && canvasSrc.includes("fb.fill"),
);
const sceneSrc = readFileSync("src/components/render/scene3d/SceneCanvas.tsx", "utf8");
check(
  "SceneCanvas：三处消费各自订阅，回落分支穿用户色板",
  (sceneSrc.match(/useScene3dUserPalette\(\)/g) ?? []).length >= 3 &&
    sceneSrc.includes("resolveScene3dColor(obj.color, index, userPalette)"),
);
check(
  "voxel 几何构建透传用户色板",
  readFileSync("src/lib/chat/voxel.ts", "utf8").includes(
    "resolveScene3dColor(colorName, fallbackIndex, userPalette)",
  ),
);
const panelSrc = readFileSync("src/components/render/BlockEditPanel.tsx", "utf8");
check(
  "编辑面板「设为默认」：当前样式与偏好面交集写入 + 保留既有 palette/structural",
  panelSrc.includes("setAsDefault") &&
    panelSrc.includes("...(existingPref ?? {})") &&
    panelSrc.includes("PREF_FIELDS[block.kind]"),
);
const promptSrc = readFileSync("src/lib/chat/system-prompt.ts", "utf8");
check(
  "buildChatSystemPrompt 第三参收偏好节（null 不注入）",
  promptSrc.includes("blockPrefs?: string | null") && promptSrc.includes("if (blockPrefs)"),
);
const chatSrc = readFileSync("src/components/chat/ChatPanel.tsx", "utf8");
check(
  "ChatPanel：发送时 getState() 取快照（下一轮生效，不重建 stream 回调）",
  chatSrc.includes("blockPrefsPromptSection(usePrefsStore.getState().prefs)"),
);
const prefsPanelSrc = readFileSync("src/components/settings/BlockPrefsPanel.tsx", "utf8");
check(
  "设置页面板：色板与渲染端同源（PALETTE_TOKEN_HEX），结构偏好在此编辑（提示词通路）",
  prefsPanelSrc.includes("PALETTE_TOKEN_HEX") && prefsPanelSrc.includes("structural"),
);
check(
  "设置页挂 BlockPrefsPanel（占位卡退役）",
  readFileSync("src/app/settings/page.tsx", "utf8").includes("<BlockPrefsPanel />"),
);
