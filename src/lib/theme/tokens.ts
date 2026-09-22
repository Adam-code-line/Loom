/**
 * 主题色 —— 全项目唯一来源（Single Source of Truth）。
 *
 * 为什么要有这个文件：
 *   主题色原本散落在五个地方：`app/globals.css` 的 `--primary` / `--brand`、
 *   `tailwind.config.ts` 的阴影墨水色、`lib/artifacts/themes.ts` 的"品牌紫蓝"、
 *   `PreviewFrame` 的 iframe 基线、以及自绘图的示例色。
 *   改一次品牌色要同步改五处，漏改还不会报错——只会在界面上留下两个"看起来都像
 *   品牌色的蓝"。现在所有颜色都从这一份色阶派生：
 *
 *     1. `tailwind.config.ts` —— 通过 `addBase` 插件把下面的变量表原样写进 `:root` / `.dark`，
 *        并把 `brand` 加进配色表（于是有了 `bg-brand` / `text-brand` / `ring-brand`）。
 *     2. `app/globals.css` —— 只保留结构与效果（圆角、灰阶层级、blur、渐变），不再写颜色字面量。
 *     3. `lib/artifacts/themes.ts` —— 工件预览的"品牌蓝灰"主题直接用这里的色阶。
 *     4. `components/preview/PreviewFrame.tsx` —— iframe 基线里的 `--loom-*` 默认值同样来自这里。
 *     5. 图表 / 自绘图的灰阶也在这里（见 `NEUTRAL_HEX`），渲染器只引用不写字面量。
 *
 * 为什么是"蓝灰"：
 *   色相取 214°（落在中性灰的 220° 与商业蓝的 217° 之间），再把饱和度压到 30%~40%。
 *   结果是一条"冷、稳、不抢内容"的蓝灰——既能当品牌色用，又不会在工作台里喧宾夺主。
 *   因为它与中性灰属于同一色相家族，彩色与灰色并置时不会互相打架。
 *
 * 为什么同时提供 HSL 与 hex 两份：
 *   - HSL 分量（`214 34% 44%`）用于 CSS 变量，这样才能写出半透明：
 *     `hsl(var(--primary) / 0.2)`。
 *   - hex 用于吃不下 CSS 变量的地方：SVG 属性（自绘图块）、工件主题的 `--loom-*`、
 *     主题色卡、提示词里的示例色。
 *   两份由同一份 HSL 推导（`hslTripletToHex`），所以永远不会失配。
 *
 * 使用规范（沿用原有的克制原则）：
 *   - 只用在"必要位置"：主 CTA、聚焦环、链接 hover、Logo 圆点、选区。
 *   - 装饰性位置（卡片底、徽章、图标容器、图表数据系列）一律用中性灰阶，禁止滥用。
 *   - 需要新颜色时，先想清楚它属于哪一类：品牌色 → `BRAND_HSL`，中性 → `NEUTRAL_HEX`，
 *     功能色（成功 / 警告 / 错误）→ 下面的 `APP_TOKENS`。不要就地写一个新的色值。
 */

/** 品牌色相（HSL 的 H）。改这一个数字，整套主题色会跟着偏冷或偏蓝。 */
export const BRAND_HUE = 214;

export type BrandStep =
  | 50
  | 100
  | 200
  | 300
  | 400
  | 500
  | 600
  | 700
  | 800
  | 900;

/**
 * 蓝灰色阶（HSL 分量，形如 `H S% L%`，不带 `hsl()` 包装）。
 * 写法与 `globals.css` 里的其它变量一致，所以可以直接 `hsl(var(--x))`。
 */
export const BRAND_HSL: Record<BrandStep, string> = {
  50: "214 34% 96%",
  100: "214 32% 92%",
  200: "214 28% 84%",
  300: "214 26% 72%",
  400: "214 28% 58%",
  500: "214 32% 50%",
  /** 主色：浅色模式下的按钮底 / 聚焦环 / 选区。与白字对比度 5.5:1。 */
  600: "214 34% 44%",
  700: "215 38% 36%",
  800: "216 40% 27%",
  900: "217 42% 18%",
};

/** 把 `"214 34% 44%"` 这样的 HSL 分量串转成 `#4A6B96`。 */
function hslTripletToHex(triplet: string): string {
  // 用 parseFloat 而不是 Number：分量带百分号（`34%`），Number 会得到 NaN。
  const [h, s, l] = triplet.split(/\s+/).map((part) => parseFloat(part));
  const sat = s / 100;
  const light = l / 100;
  const a = sat * Math.min(light, 1 - light);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`.toUpperCase();
}

/**
 * 同一色阶的 hex 形式（由 `BRAND_HSL` 推导，不要单独维护）。
 * 用在 SVG 属性、工件主题变量、色卡等"喂不进 CSS 变量"的位置。
 */
export const BRAND_HEX: Record<BrandStep, string> = {
  50: hslTripletToHex(BRAND_HSL[50]),
  100: hslTripletToHex(BRAND_HSL[100]),
  200: hslTripletToHex(BRAND_HSL[200]),
  300: hslTripletToHex(BRAND_HSL[300]),
  400: hslTripletToHex(BRAND_HSL[400]),
  500: hslTripletToHex(BRAND_HSL[500]),
  600: hslTripletToHex(BRAND_HSL[600]),
  700: hslTripletToHex(BRAND_HSL[700]),
  800: hslTripletToHex(BRAND_HSL[800]),
  900: hslTripletToHex(BRAND_HSL[900]),
};

/**
 * 中性灰阶（slate 色阶）的 hex 形式。
 *
 * 图表与自绘图刻意**不与品牌色联动**——数据系列用不同灰度区分，比给每条线上色更克制，
 * 也不会在工作台里跟主题色抢注意力（这一点在设计风格里是明确写下的）。
 * 但"哪个灰"仍然只有一处定义：就是这里。
 */
export const NEUTRAL_HEX = {
  0: "#FFFFFF",
  50: "#F8FAFC",
  100: "#F1F5F9",
  200: "#E2E8F0",
  300: "#CBD5E1",
  400: "#94A3B8",
  500: "#64748B",
  600: "#475569",
  700: "#334155",
  800: "#1E293B",
  900: "#0F172A",
} as const;

/** 中性灰阶里最深的那个（等价于 slate-900），写作 `NEUTRAL_HEX[1000]` 反而不如具名清楚。 */
export const INK = NEUTRAL_HEX[900];

/**
 * 阴影用的"墨水色"（HSL 分量）。
 * 为什么不复用 `--foreground`：深色模式下 `--foreground` 会变浅，阴影会变成一层发光的白，
 * 而卡片阴影在任何模式下都应该是一层"压暗"。所以它是一个独立的常量。
 */
export const SHADOW_INK = "220 43% 11%";

/**
 * 应用界面（父文档）的语义变量表。
 *
 * 这些就是 Tailwind 消费的那批变量（`bg-background` / `text-muted-foreground` …）。
 * 由 `tailwind.config.ts` 的 `addBase` 插件写进 CSS，因此 `globals.css` 里不再重复定义。
 * 分层原则：
 *   - 品牌色（`--primary` / `--ring` / `--brand` / `--info`）→ 变量值取自 `BRAND_HSL`；
 *   - 中性与结构（背景、卡片、灰阶、边框、圆角）→ 就地定义，因为它们与品牌色无关；
 *   - 功能色（成功 / 警告 / 错误）→ 各自独立，不属于品牌色系。
 */
export const APP_TOKENS: {
  light: Record<string, string>;
  dark: Record<string, string>;
} = {
  light: {
    /* 底色：浅灰白（近白但带一层冷灰），现代 SaaS 工作台的典型底。
       卡片（--card）保持纯白，浮在灰白底上形成层次，而不是整屏发白。 */
    "--background": "220 20% 97%",
    "--foreground": "222 47% 11%",
    "--card": "0 0% 100%",
    "--card-foreground": "222 47% 11%",
    "--popover": "0 0% 100%",
    "--popover-foreground": "222 47% 11%",

    /* 主题色：蓝灰。仅用于主 CTA、聚焦环、链接 hover、Logo 圆点、选区。
       装饰性位置（卡片背景、徽章、icon 容器）一律改用黑白灰，禁止滥用。 */
    "--primary": BRAND_HSL[600],
    "--primary-foreground": "0 0% 100%",
    "--ring": BRAND_HSL[600],

    /* 品牌色：与 --primary 同源（同一个色阶步进），仅供 bg-brand / text-brand 这类
       "品牌标识"位置使用；语义上它回答"Loom 是谁"，--primary 回答"主操作是什么"。 */
    "--brand": BRAND_HSL[600],
    "--brand-foreground": "0 0% 100%",

    /* 中性灰阶：标题栏 / 底栏 / 徽章 / 次要文本。
       比 --background 略深一档，让"标题框"在灰白底上能自然分离出来。 */
    "--secondary": "220 16% 93.5%",
    "--secondary-foreground": "222 47% 11%",
    "--muted": "220 16% 94%",
    "--muted-foreground": "220 9% 46%",
    "--accent": "220 16% 94%",
    "--accent-foreground": "222 47% 11%",

    /* 顶栏/底栏专用：介于背景与 secondary 之间的一道浅灰，
       配合 backdrop-blur 呈现"悬浮工具条"的现代质感。 */
    "--surface-bar": "220 18% 98.5%",

    /* body 顶部高光的起始色：纯白过渡到背景色，给"现代工作台"一点光线感。
       它是一条刻意不做彩色的渐变，所以两套模式用同一个值。 */
    "--surface-highlight": "0 0% 100%",

    /* 功能色：与品牌色无关，各自独立。 */
    "--destructive": "0 84% 60%",
    "--destructive-foreground": "0 0% 100%",
    "--success": "142 71% 45%",
    "--warning": "38 92% 50%",
    "--info": BRAND_HSL[600],

    "--border": "220 14% 89%",
    "--input": "220 14% 89%",
    "--radius": "0.75rem",
  },

  dark: {
    "--background": "222 47% 6%",
    "--foreground": "220 14% 96%",
    "--card": "222 47% 8%",
    "--card-foreground": "220 14% 96%",
    "--popover": "222 47% 8%",
    "--popover-foreground": "220 14% 96%",

    /* 深色下主色不变：它处在中间明度（44%），
       对白字仍有 5.5:1，对深底（6%）也足够显眼，不必为暗色调一套新值。 */
    "--primary": BRAND_HSL[600],
    "--primary-foreground": "0 0% 100%",
    "--ring": BRAND_HSL[600],
    "--brand": BRAND_HSL[600],
    "--brand-foreground": "0 0% 100%",

    "--secondary": "222 47% 12%",
    "--secondary-foreground": "220 14% 96%",
    "--muted": "222 47% 12%",
    "--muted-foreground": "220 9% 65%",
    "--accent": "222 47% 14%",
    "--accent-foreground": "220 14% 96%",
    "--surface-bar": "222 47% 7%",
    /* --surface-highlight 不在深色里覆写：它是一条刻意不做彩色的高光，
       两套模式共用 :root 里的同一个值。 */

    "--destructive": "0 72% 51%",
    "--destructive-foreground": "0 0% 100%",

    "--border": "222 47% 16%",
    "--input": "222 47% 16%",
  },
};

/**
 * 工件预览的语义 Token 默认值 —— 也就是"中性灰"主题本身。
 *
 * 这些变量描述的是**工件内容**，不是 Loom 应用界面。白名单区块（hero / features / cta …）
 * 只引用它们，因此"换主题"= 换变量表，新增区块会自动跟随。
 *
 * 为什么默认值要在这里（而不是只在 PreviewFrame 里）：
 *   - 工件在对话流里是直接渲染在父文档中的（`ArtifactBlock`），没有 iframe 的 BASE_CSS 兜底，
 *     所以父文档也必须有一份同名默认值 → 由 Tailwind 的 `addBase` 写进 `:root`；
 *   - iframe 首帧需要一份内联的副本（生产环境父文档是外链 CSS，克隆进 iframe 后是异步生效的）
 *     → 由 `PreviewFrame` 用 `previewTokenCss()` 生成。
 *   两边同源，不会再出现"改了 globals.css 忘了改 BASE_CSS"。
 *
 * 主题覆写值见 `src/lib/artifacts/themes.ts`。
 */
export const PREVIEW_TOKEN_DEFAULTS: Record<string, string> = {
  "--loom-surface": NEUTRAL_HEX[0],
  "--loom-surface-alt": NEUTRAL_HEX[50],
  "--loom-heading": NEUTRAL_HEX[900],
  "--loom-body": NEUTRAL_HEX[600],
  "--loom-muted": NEUTRAL_HEX[500],
  "--loom-border": NEUTRAL_HEX[200],
  "--loom-strong": NEUTRAL_HEX[900],
  "--loom-strong-fg": NEUTRAL_HEX[0],
  "--loom-strong-body": NEUTRAL_HEX[300],
  "--loom-strong-alt": NEUTRAL_HEX[700],
  "--loom-btn": NEUTRAL_HEX[900],
  "--loom-btn-fg": NEUTRAL_HEX[0],
  /* 选区高亮：唯一一个"跟随品牌色"的工件变量 ——
     工作台里的选中边框与应用的聚焦环是同一件事，颜色必须一致。 */
  "--loom-accent": BRAND_HEX[600],
};

/** 把变量表编译成一段 CSS 声明块，供 PreviewFrame 内联进 iframe。 */
export function previewTokenCss(selector = ":root"): string {
  const decls = Object.entries(PREVIEW_TOKEN_DEFAULTS)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n");
  return `${selector} {\n${decls}\n}`;
}

/**
 * 交给 Tailwind `addBase` 的完整变量表 —— 也就是最终写进页面的那份。
 *
 * 应用变量与工件变量挂在同一处，是因为二者都必须存在于父文档：
 * 应用界面本身要用 `--primary` 等；而工件在对话流里是**直接渲染在父文档中**的
 * （`components/render/ArtifactBlock.tsx`），没有 iframe 的 BASE_CSS 兜底，
 * 所以父文档也必须持有同名同值的 `--loom-*` 默认值。
 *
 * `.dark` 刻意不覆盖 `--loom-*`：工件长什么样由工件自己的主题决定，
 * 不应该被应用界面的明暗模式牵着走（两件事没有必然联系）。
 */
export function baseCssVars(): Record<string, Record<string, string>> {
  return {
    ":root": { ...APP_TOKENS.light, ...PREVIEW_TOKEN_DEFAULTS },
    ".dark": APP_TOKENS.dark,
  };
}
