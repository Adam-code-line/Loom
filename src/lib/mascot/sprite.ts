import {
  APPEARANCE_PALETTES,
  BRAND_HEX,
  DEFAULT_PALETTE_ID,
  NEUTRAL_HEX,
} from "@/lib/theme/tokens";

/**
 * 鲁姆（Lum）的状态与素材映射 —— 虚拟形象方案 §2/§3（docs/02-3D与世界块/虚拟形象方案.md）。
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

/** 显示尺寸档位（交互优化 I3，方案 §3.7）：自动窄屏降档，手动可选 72/96/120。 */
export type MascotSize = "auto" | "sm" | "md" | "lg";

export const MASCOT_SIZE_OPTIONS: readonly MascotSize[] = ["auto", "sm", "md", "lg"];

/** 自动档的窄屏断点（px）：严格小于它用 sm。 */
export const MASCOT_AUTO_BREAKPOINT = 640;

export const MASCOT_SIZES: Record<Exclude<MascotSize, "auto">, number> = {
  sm: 72,
  md: 96,
  lg: 120,
};

/** 尺寸档位 → 实际像素（纯函数；非法/缺失值一律回落 auto）。 */
export function resolveMascotSize(
  size: MascotSize | string | null | undefined,
  viewportWidth: number,
): number {
  const raw = typeof size === "string" ? size : "auto";
  const picked: MascotSize = raw === "sm" || raw === "md" || raw === "lg" ? raw : "auto";
  if (picked === "auto") {
    return viewportWidth < MASCOT_AUTO_BREAKPOINT ? MASCOT_SIZES.sm : MASCOT_SIZES.md;
  }
  return MASCOT_SIZES[picked];
}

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

/* ── P2：丝线跟随色板换装 ──────────────────────────────────────────────
 * 方案 §2.2 的"P2 资产重着色"落地为 **CSS filter 实时派生**，不改资产文件：
 * 素材里唯一的高饱和色是丝线（身体白/ slate 阶几乎不带色相），
 * 所以对整张图做 hue-rotate 等价于只给丝线换色，与 tokens.ts 的派生策略
 * 完全同构（"dh = 目标色相 − 素材基准"整体旋转，蓝灰家族旋转、中性色不动）。 */

/**
 * 素材丝线的基准色相 = 设定图烤进 PNG 的那个蓝（历史品牌色 222）。
 * **它不是品牌当前色相**（基表赭金 30、站点默认玄墨 220），所以每个色板
 * 都按 dh = 目标色相 − 222° 做补偿旋转——否则鲁姆的丝线会留在蓝色里，
 * 与界面色调打架。
 * CSS hue-rotate 是矩阵近似，大角度旋转的颜色不精确——接受这层近似，
 * 素材重画不在本轮范围（与"素材是二进制美术资产"的既有约定一致）。
 */
export const ART_SILK_HUE = 222;

/**
 * 色板 id → 丝线换装 filter。赭金（恒等基表）的 dh = 30 − 222 = −192°，
 * 玄墨（站点默认色板）是 −2° + saturate(0.55)——都返回 filter（把素材旋到
 * 当前品牌色）；satMul 让丝线跟着压饱和；
 * **不用 lMul 做 brightness**——它只该作用于品牌色阶（按钮 AA），套到
 * 整张图上会把身体的中性白一起压灰。
 */
export function mascotSilkFilter(paletteId: string | undefined): string | undefined {
  if (!paletteId) return undefined;
  const p = APPEARANCE_PALETTES.find((x) => x.id === paletteId);
  if (!p) return undefined;
  const dh = p.hue - ART_SILK_HUE;
  if (dh === 0 && p.satMul === 1) return undefined;
  return `hue-rotate(${dh}deg) saturate(${p.satMul})`;
}

/** 从外观偏好对象取色板 id → 鲁姆 filter；dock 与设置页预览共用同一口径（B5）。 */
export function mascotFilterFromAppearance(appearance: unknown): string | undefined {
  const palette =
    appearance && typeof appearance === "object" && "palette" in appearance
      ? (appearance as { palette?: unknown }).palette
      : undefined;
  const paletteId =
    typeof palette === "string" && palette.length > 0 ? palette : DEFAULT_PALETTE_ID;
  return mascotSilkFilter(paletteId);
}
