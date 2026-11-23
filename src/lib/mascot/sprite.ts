import { BRAND_HEX, NEUTRAL_HEX } from "@/lib/theme/tokens";

/**
 * 鲁姆（Lum）的状态与素材映射 —— 虚拟形象方案 §2/§3（docs/虚拟形象方案.md）。
 *
 * 形象来源：用户指定的浅色版设定图
 * `generated-images/mascot/Pixel_art_sprite_sheet__light__2026-11-23T12-01-40.png`
 * （2 列 × 3 行，六个姿态）。`scripts/build_mascot_assets.py` 把它裁成
 * `public/mascot/<state>.png`：透明底、正方形、256×256，明暗模式都能用。
 *
 * 为什么不手写 16×16 像素矩阵：那版和设定图的质感差距明显；直接采用设定图，
 * 每态一张图 + CSS 微动效（见 globals.css 的 mascot-* 关键帧）更接近用户
 * 选定的形象。帧动画留给 P1/硬件端（StickS3 的 16×16 逐帧是另一套渲染器）。
 *
 * 颜色规矩（方案 §2.2）：素材是二进制美术资产，色值烤在 PNG 里；
 * 组件里的边框、阴影、光晕一律从 tokens.ts 取，不写颜色字面量。
 * 下面导出的 BRAND/NEUTRAL 只供回归测试核对"素材主色与主题同源"。
 */

/** 基准网格：素材统一 256×256，逻辑上仍是方案 §2.3 的 16×16 放大 16 倍。 */
export const ASSET_SIZE = 256;

/** 鲁姆的七个状态（方案 §3.1 枚举；状态机同源，见 machine.ts）。 */
export type MascotState =
  | "idle"
  | "thinking"
  | "weaving"
  | "celebrating"
  | "error"
  | "sleeping"
  | "listening";

export const MASCOT_STATES: readonly MascotState[] = [
  "idle",
  "thinking",
  "weaving",
  "celebrating",
  "error",
  "sleeping",
  "listening",
];

/**
 * 状态 → 素材路径。设定图只有六态，`listening`（P1 输入框聚焦时抬头看）
 * 复用 idle 图，靠 CSS 的 `mascot-listen` 轻微上仰区分，不单独画一张。
 */
export const STATE_ART: Record<MascotState, string> = {
  idle: "/mascot/idle.png",
  thinking: "/mascot/thinking.png",
  weaving: "/mascot/weaving.png",
  celebrating: "/mascot/celebrating.png",
  error: "/mascot/error.png",
  sleeping: "/mascot/sleeping.png",
  listening: "/mascot/idle.png",
};

/** 状态 → 微动效 class（纯 transform / opacity，见 globals.css）。 */
export const STATE_ANIM: Record<MascotState, string> = {
  idle: "mascot-bob",
  thinking: "mascot-tilt",
  weaving: "mascot-weave",
  celebrating: "mascot-hop",
  error: "mascot-droop",
  sleeping: "mascot-breathe",
  listening: "mascot-listen",
};

/**
 * 素材主色与主题的对照表（**只用于回归断言**，渲染不消费）。
 * 设定图里的丝线是品牌蓝、身体是中性白——与 tokens.ts 同源。
 */
export const ART_PALETTE_SOURCE = {
  silk: BRAND_HEX[600],
  silkHighlight: BRAND_HEX[400],
  body: NEUTRAL_HEX[0],
  outline: NEUTRAL_HEX[900],
} as const;
