import { readFileSync } from "node:fs";

import { check } from "./_harness";

/* ── 外观偏好层（块个性化定制方案 §12.3，期③）────────────────────── */

import {
  APPEARANCE_PALETTES,
  BASE_PALETTE_ID,
  DEFAULT_PALETTE_ID,
  BRAND_HSL,
  APP_TOKENS,
  SURFACE_VARS,
  appearanceCss,
  baseCssVars,
  deriveAppearanceTokens,
  deriveBrandHsl,
  resolveAppearanceCss,
} from "../src/lib/theme/tokens";

/* ── WCAG 对比度（真计算：色板换装的红线在这里把守） ─────────────── */
function relLuminance(hex: string): number {
  const n = hex.replace("#", "");
  const chan = (i: number) => {
    const c = parseInt(n.slice(i * 2, i * 2 + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(0) + 0.7152 * chan(1) + 0.0722 * chan(2);
}
function contrastVsWhite(hex: string): number {
  return (1.05) / (relLuminance(hex) + 0.05);
}

check("预设色板 ≥5 个、id 唯一、默认在列", APPEARANCE_PALETTES.length >= 5 && new Set(APPEARANCE_PALETTES.map((p) => p.id)).size === APPEARANCE_PALETTES.length && APPEARANCE_PALETTES.some((p) => p.id === DEFAULT_PALETTE_ID));

for (const p of APPEARANCE_PALETTES) {
  const scale = deriveBrandHsl(p);
  const tokens = deriveAppearanceTokens(p);
  // 白字 on --primary：按钮/文字档，红线 AA。
  check(
    `${p.label}: 白字 on 600 档 ≥ 4.5:1（实测 ${contrastVsWhite(scale[600]).toFixed(2)}）`,
    contrastVsWhite(scale[600]) >= 4.5,
  );
  // 白字 on --brand：只承载品牌图形 / 圆点徽记（非正文），红线 3:1。
  // Logo 已改用固定 --logo（见下），不再吃 --brand。
  check(
    `${p.label}: 白字 on 品牌 vivid/400 ≥ 3:1（实测 ${contrastVsWhite(tokens.light["--brand"]).toFixed(2)} / ${contrastVsWhite(tokens.dark["--brand"]).toFixed(2)}）`,
    contrastVsWhite(tokens.light["--brand"]) >= 3 && contrastVsWhite(tokens.dark["--brand"]) >= 3,
  );
}

/* ── 恒等变换锁定：恒等色板 ≡ 既有手调表（重构不出痕） ───────────── */
const base = APPEARANCE_PALETTES.find((p) => p.id === BASE_PALETTE_ID)!;
check(
  "恒等色板（赭金）色阶 ≡ BRAND_HSL（逐档恒等）",
  (Object.keys(BRAND_HSL) as unknown as Array<keyof typeof BRAND_HSL>).every((k) => deriveBrandHsl(base)[k] === BRAND_HSL[k]),
);
check(
  "恒等色板 token ≡ APP_TOKENS（表面系除外——阻尼对任何色板恒定生效，但恒等板不注入、渲染无影响）",
  Object.entries(APP_TOKENS.light).every(
    ([k, v]) =>
      SURFACE_VARS.includes(k) || deriveAppearanceTokens(base).light[k] === v,
  ) &&
    Object.entries(APP_TOKENS.dark).every(
      ([k, v]) =>
        SURFACE_VARS.includes(k) || deriveAppearanceTokens(base).dark[k] === v,
    ),
);
check("功能色不被色相旋转劫持（destructive/success/warning 原样）", deriveAppearanceTokens(APPEARANCE_PALETTES.find((p) => p.id === "violet")!).light["--destructive"] === APP_TOKENS.light["--destructive"]);

/* ── 注入行为 ───────────────────────────────────────────────────── */
check(
  "恒等色板（赭金）不注入（appearanceCss = null，默认表即真相）",
  BASE_PALETTE_ID === "ochre" && appearanceCss(BASE_PALETTE_ID) === null,
);
const css = appearanceCss("violet") ?? "";
check(
  "覆写 CSS 用 :not(...) 提权（与注入顺序无关地压过默认表）+ 明暗双块",
  css.includes(":root:not([data-loom-default-palette])") && css.includes("html.dark:not([data-loom-default-palette])"),
);
check("未知色板 / 坏值降级为 null（appearanceCss 原始层）", appearanceCss("nope") === null && appearanceCss("") === null);
check(
  "站点默认色板＝玄墨：缺省 / 非法值回落玄墨覆写，显式赭金回落默认表",
  DEFAULT_PALETTE_ID === "graphite" &&
    resolveAppearanceCss(undefined) === appearanceCss("graphite") &&
    resolveAppearanceCss("nope") === appearanceCss("graphite") &&
    resolveAppearanceCss("ochre") === null &&
    (appearanceCss("graphite") ?? "").includes("--primary"),
);
check("--loom-accent 跟随色板（工件选区与应用聚焦环不脱钩）", css.includes("--loom-accent"));

/* ── 接线：SSR 首绘注入 + 客户端实时换装 ─────────────────────────── */
const layoutSrc = readFileSync("src/app/layout.tsx", "utf8");
check(
  "root layout async + SSR 注入（匿名/无偏好也注入玄墨默认覆写，首绘无闪变）",
  layoutSrc.includes("getAppearanceCssFor(user?.id ?? null)") && layoutSrc.includes('id="loom-appearance"'),
);
const syncSrc = readFileSync("src/components/theme/AppearanceSync.tsx", "utf8");
check(
  "AppearanceSync：未 hydrate 不碰标签（不闪回默认）+ 统一口径 resolveAppearanceCss",
  syncSrc.includes("if (!loaded) return") && syncSrc.includes("resolveAppearanceCss(appearance?.palette)"),
);
const panelSrc = readFileSync("src/components/settings/AppearancePanel.tsx", "utf8");
check(
  "外观面板：小样与真实变量同源（deriveBrandHex）+ 乐观写 appearance 偏好",
  panelSrc.includes("deriveBrandHex(p)") && panelSrc.includes("setPref(APPEARANCE_SCOPE"),
);
const serverSrc = readFileSync("src/lib/preferences/server.ts", "utf8");
check(
  "服务端助手读 appearance scope + 坏 json / 无偏好回落玄墨默认覆写",
  serverSrc.includes('scope: "appearance"') && serverSrc.includes("resolveAppearanceCss") && serverSrc.includes("catch"),
);

/* ── ③b：next-themes 收编 mode.ts ───────────────────────────────── */
const providerSrc = readFileSync("src/components/providers/ThemeProvider.tsx", "utf8");
check(
  "ThemeProvider：attribute=class（.dark 变量表口径）+ storageKey 沿用 loom-theme（老用户选择存活）",
  providerSrc.includes('attribute="class"') && providerSrc.includes("THEME_STORAGE_KEY"),
);
const useThemeSrc = readFileSync("src/lib/hooks/use-theme.ts", "utf8");
check(
  "use-theme 是 next-themes 的形状适配层（{mode,resolved,mounted,setTheme}，消费点零改动）",
  useThemeSrc.includes("useNextTheme") && useThemeSrc.includes("setTheme: (next: ThemeMode)"),
);
check(
  "手写防闪烁脚本退役（layout 不再内联 THEME_BOOTSTRAP_SCRIPT，改挂 ThemeProvider）",
  !layoutSrc.includes("THEME_BOOTSTRAP_SCRIPT") && layoutSrc.includes("<ThemeProvider>"),
);
check(
  "mode.ts 只剩格式层（类型 + 存储键，无 DOM 操作——读写收编后不并存两套实现）",
  !readFileSync("src/lib/theme/mode.ts", "utf8").includes("documentElement"),
);

/* ── Logo 固定玄墨（不随色板旋转；--brand 仍承载渐变/光晕/织线）──── */
const logoSrc = readFileSync("src/components/brand/Logo.tsx", "utf8");
check(
  "LogoMark 内联 SVG + fill 走 var(--logo)（<img> 隔离文档吃不到 CSS 变量，写死 hex 的旧实现退役）",
  logoSrc.includes("hsl(var(--logo))") && !logoSrc.includes("logo-icon.svg") && !/#[0-9a-fA-F]{6}/.test(logoSrc),
);
const baseVars = baseCssVars();
const graphite = APPEARANCE_PALETTES.find((p) => p.id === "graphite")!;
const graphiteTokens = deriveAppearanceTokens(graphite);
check(
  "--logo ≡ 玄墨色板的 --brand（浅 vivid / 深 400，明暗各换一档）",
  baseVars[":root"]["--logo"] === graphiteTokens.light["--brand"] &&
    baseVars[".dark"]["--logo"] === graphiteTokens.dark["--brand"] &&
    baseVars[":root"]["--logo"] !== baseVars[".dark"]["--logo"],
);
check(
  "色板覆写 CSS 不碰 --logo（换任何色板 Logo 恒为玄墨）",
  !(appearanceCss("cosmos") ?? "").includes("--logo") &&
    !(appearanceCss("ember") ?? "").includes("--logo"),
);

/* ── 表面系：素麻不换布，夜织换夜色但压饱和（织机版 §1.3 语义）──── */
const ember = APPEARANCE_PALETTES.find((x) => x.id === "ember")!;
const emberTokens = deriveAppearanceTokens(ember);
const satOf = (t: string) => parseFloat(t.split(/\s+/)[1] ?? "");
const hueOf = (t: string) => parseFloat(t.split(/\s+/)[0] ?? "");
// 品牌转暖金后与布面同属暖色相段，旋转边界靠显式名单（LIGHT_ROTATE_VARS）——
// 素麻的表面不在名单里，色板旋转完全碰不到它们，
// "换色板只换墨与线，布面保持亚麻底色"就是这条断言。
check(
  "素麻表面保持亚麻底色（不参与色板旋转）",
  ["--background", "--card", "--popover", "--surface-bar"].every(
    (k) => emberTokens.light[k] === APP_TOKENS.light[k],
  ),
);
// 夜织的深色表面随色板换色温（349°），但饱和度被阻尼压到 40%，
// 大面积不会变成"粉夜/紫夜"。
check(
  "夜织表面随色板换色温且饱和度被阻尼（大面积不浓）",
  ["--background", "--card", "--popover", "--surface-bar"].every((k) => {
    const base = satOf(APP_TOKENS.dark[k]);
    const got = satOf(emberTokens.dark[k]);
    return (
      hueOf(emberTokens.dark[k]) === 349 &&
      got <= base * 0.4 + 0.05 &&
      got > 0
    );
  }),
);
// 小面积元素保留色相个性：深色下的边框/经线/图表灰阶只旋转、不阻尼。
check(
  "小面积元素（border/warp/chart-grid）不被阻尼",
  ["--border", "--warp", "--chart-grid"].every(
    (k) =>
      hueOf(emberTokens.dark[k]) === 349 &&
      satOf(emberTokens.dark[k]) > satOf(APP_TOKENS.dark[k]) * 0.5,
  ),
);
// 织线与布纹线跟随色板（首页织机 / 梭标 / 缝合线都读这些变量）。
check(
  "织线 --thread 随色板旋转（两套模式都换色温、明度不变）",
  emberTokens.light["--thread"] !== APP_TOKENS.light["--thread"] &&
    emberTokens.dark["--thread"] !== APP_TOKENS.dark["--thread"] &&
    satOf(emberTokens.light["--thread"]) === satOf(APP_TOKENS.light["--thread"]) &&
    satOf(emberTokens.dark["--thread"]) === satOf(APP_TOKENS.dark["--thread"]),
);
check(
  "布纹线 --cloth-line 浅色也随色板旋转（布面纹理不留在暖色相）",
  emberTokens.light["--cloth-line"] !== APP_TOKENS.light["--cloth-line"] &&
    hueOf(emberTokens.light["--cloth-line"]) !== hueOf(APP_TOKENS.light["--cloth-line"]),
);
