/**
 * 主题色 —— 全项目唯一来源（Single Source of Truth）。
 *
 * 为什么要有这个文件：
 *   主题色原本散落在五个地方：`app/globals.css` 的 `--primary` / `--brand`、
 *   `tailwind.config.ts` 的阴影墨水色、`lib/artifacts/themes.ts` 的"品牌紫蓝"、
 *   工件预览的 `--loom-*` 默认值、以及自绘图的示例色。
 *   改一次品牌色要同步改五处，漏改还不会报错——只会在界面上留下两个"看起来都像
 *   品牌色的蓝"。现在所有颜色都从这一份色阶派生：
 *
 *     1. `tailwind.config.ts` —— 通过 `addBase` 插件把下面的变量表原样写进 `:root` / `.dark`，
 *        并把 `brand` 加进配色表（于是有了 `bg-brand` / `text-brand` / `ring-brand`）。
 *     2. `app/globals.css` —— 只保留结构与效果（圆角、灰阶层级、blur、渐变），不再写颜色字面量。
 *     3. `lib/artifacts/themes.ts` —— 工件预览的"品牌蓝灰"主题直接用这里的色阶。
 *     4. 工件预览的 `--loom-*` 默认值同样来自这里（见 `PREVIEW_TOKEN_DEFAULTS`）。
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
export const BRAND_HUE = 222;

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
  50: "224 92% 96%",
  100: "224 88% 92%",
  200: "223 84% 84%",
  300: "223 80% 73%",
  400: "222 78% 65%",
  500: "223 78% 60%",
  /**
   * 主色（宇宙蓝）：按钮底 / 聚焦环 / 选区。与白字对比度 **5.44:1**（过 AA）。
   * 亮度压在 52% 是被对比度倒推出来的：再亮一档（56%）只有 4.65:1，
   * 小字与按钮文字就开始发虚。"更亮"由下面的 BRAND_VIVID 承担。
   */
  600: "222 72% 52%",
  700: "223 70% 44%",
  800: "224 66% 34%",
  900: "226 62% 25%",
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
 * 鲜明品牌色（"宇宙蓝"本体）—— 与 `--primary` **刻意取不同值**。
 *
 * 为什么要分两个：
 *   `--primary` 要承载白字（按钮底），亮度被对比度约束在 52%，看起来偏稳；
 *   `--brand` 用在 Logo、渐变、光晕、星点、选区这些**不承载正文**的位置，
 *   可以用更亮更饱和的一档（58%），让界面真的"亮起来"。
 *   合并成一个值只能二选一：取亮的按钮字发虚，取稳的整体发灰。
 *
 * 分工依据的是 `tokens.ts` 里原本就有的语义区分：
 *   `--primary` 回答"主操作是什么"，`--brand` 回答"Loom 是谁"。
 */
export const BRAND_VIVID = "225 80% 58%";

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
    /* 底色：冷蓝调的浅底，**但不是纯白**——整屏纯白看久了刺眼。
       三档从暗到亮：background(95%) → card(97.5%) → surface-highlight(100%)，
       卡片浮在底上形成层次，最亮的一档留给顶部高光那道"光从上面来"。

       压暗背景会**同时**压低文字对比度，所以次要文本（--muted-foreground）
       必须跟着压一档：留在 46% 的话它在新底上只有约 4.3:1，掉出 AA。
       现在实测：正文 15.72:1、次要文本 4.93:1（都过 AA）。 */
    "--background": "222 40% 95%",
    "--foreground": "222 47% 11%",
    "--card": "222 40% 97.5%",
    "--card-foreground": "222 47% 11%",
    "--popover": "222 40% 97.5%",
    "--popover-foreground": "222 47% 11%",

    /* 主题色：蓝灰。仅用于主 CTA、聚焦环、链接 hover、Logo 圆点、选区。
       装饰性位置（卡片背景、徽章、icon 容器）一律改用黑白灰，禁止滥用。 */
    "--primary": BRAND_HSL[600],
    "--primary-foreground": "0 0% 100%",
    "--ring": BRAND_HSL[600],

    /* 品牌色：比 --primary 更亮一档（见 BRAND_VIVID 的说明）。
       仅供 bg-brand / text-brand / 渐变 / 光晕 / 星点这类"品牌标识"位置使用；
       语义上它回答"Loom 是谁"，--primary 回答"主操作是什么"。
       --brand-foreground 只用于 Logo 圆点里的小图标，不承载正文。 */
    "--brand": BRAND_VIVID,
    "--brand-foreground": "0 0% 100%",

    /* 中性灰阶：标题栏 / 底栏 / 徽章 / 次要文本。
       比 --background 略深一档，让"标题框"在灰白底上能自然分离出来。 */
    "--secondary": "220 16% 90%",
    "--secondary-foreground": "222 47% 11%",
    "--muted": "220 16% 90.5%",
    /* 随背景一起压暗（见 --background 的说明）：它是最接近"掉出 AA"的那一个。 */
    "--muted-foreground": "220 9% 42%",
    "--accent": "220 16% 90.5%",
    "--accent-foreground": "222 47% 11%",

    /* 顶栏/底栏专用：介于背景与 secondary 之间的一道浅灰，
       配合 backdrop-blur 呈现"悬浮工具条"的现代质感。 */
    "--surface-bar": "220 18% 96%",

    /* body 顶部高光的起始色：纯白过渡到背景色，给"现代工作台"一点光线感。
       它是一条刻意不做彩色的渐变，所以两套模式用同一个值。 */
    "--surface-highlight": "0 0% 100%",

    /* 功能色：与品牌色无关，各自独立。 */
    "--destructive": "0 84% 60%",
    "--destructive-foreground": "0 0% 100%",
    "--success": "142 71% 45%",
    "--warning": "38 92% 50%",
    "--info": BRAND_HSL[600],

    /* 边框跟着背景压一档：背景变暗后，停在 89% 的边框会被"吃掉"。 */
    "--border": "220 14% 86%",
    "--input": "220 14% 86%",
    "--radius": "0.75rem",

    /* 图表（ChartBlock / CanvasBlock）：
       数据系列仍然用中性灰阶、不上品牌色（避免跟主 CTA 抢注意力），
       但**必须是变量而不是常量**——"哪个灰"要跟着明暗模式翻转：
       浅色底上用深灰（越深越突出），深色底上用浅灰。
       写成常量时深色模式下的柱子是接近黑的深灰，压在近黑卡片上等于看不见。
       --chart-grid 网格线、--chart-axis 轴标签同理。
       注意：var() 的回退值要写成 HSL 分量（"222 47% 11%"）而不是 hex，
       否则 hsl(var(--chart-1, #0F172A)) 会解析失败。 */
    "--chart-1": "222 47% 11%",
    "--chart-2": "215 25% 27%",
    "--chart-3": "215 16% 47%",
    "--chart-4": "215 20% 65%",
    "--chart-5": "213 27% 84%",
    "--chart-grid": "214 32% 91%",
    "--chart-axis": "215 20% 65%",

    /* 画布块（AI 示意图）的节点填充。
       提示词教模型用变量上色，但模型常写死黑/白，或照旧示例写出一个不存在的
       变量——fill 无效时 SVG 会回落成纯黑，浅色模式下黑块再叠黑字直接没法看。
       渲染层（CanvasBlock.normalizeColor）把这类值归一化到这里：
       浅色下浅灰底 + 深描边，深色下亮一档的深灰底 + 浅描边，明暗都保得住对比度。 */
    "--canvas-node": "222 30% 96%",
  },

  dark: {
    /**
     * 背景是**宇宙黑**：近乎纯黑，只带一丝蓝（饱和 45% 但亮度只有 5%，
     * 看上去就是黑，不是蓝）。
     *
     * 为什么不整屏深蓝：蓝一旦铺满，真正该被看见的品牌蓝就显不出来了——
     * 到处都是蓝，等于没有蓝。所以这里把蓝留给"有形的那一层"：卡片、
     * 工具栏、边框、以及品牌组件本身。层次从下往上逐渐变亮：
     * 背景(5%) → 工具栏(8%) → 卡片(11%) → 次级(15%) → 边框(20%)。
     */
    "--background": "228 45% 5%",
    "--foreground": "220 15% 92%",
    /* 卡片 / 弹层：主题蓝。它们浮在宇宙黑上，是界面里的"实体"。 */
    "--card": "226 45% 11%",
    "--card-foreground": "220 15% 92%",
    "--popover": "226 45% 11%",
    "--popover-foreground": "220 15% 92%",

    /* 深色下主色不变：它处在中间明度（52%），
       对白字仍有 5.44:1，对深底也足够显眼，不必为暗色调一套新值。 */
    "--primary": BRAND_HSL[600],
    "--primary-foreground": "0 0% 100%",
    "--ring": BRAND_HSL[600],
    /**
     * 品牌色**比浅色档更亮一档**：BRAND_VIVID（58%）在浅底上够用，压到
     * 宇宙黑 / 蓝卡片上却只有 4.17:1 与 3.80:1——小字（徽章、链接、eyebrow）
     * 会掉出 AA。提到 400 这一档（65%）后是 5.5:1 与 4.9:1。
     *
     * 这是深色模式的普遍规律：底变暗之后，强调色要提亮才能维持同样的
     * 对比度。Logo、光晕、星点同样受益。
     */
    "--brand": BRAND_HSL[400],
    "--brand-foreground": "0 0% 100%",

    "--secondary": "226 40% 15%",
    "--secondary-foreground": "220 15% 92%",
    "--muted": "226 40% 15%",
    "--muted-foreground": "220 12% 65%",
    "--accent": "226 40% 15%",
    "--accent-foreground": "220 15% 92%",
    "--surface-bar": "226 45% 8%",
    /* 顶部高光**必须**在这里覆写：它在 :root 里是纯白，给浅色底充当
       "光从上面来"的那一笔；深色下沿用就会在页面顶部平白出现一条白色渐变。
       取比背景略亮一档的同色相值：保留"上面更亮"的层次，但不引入白色。 */
    "--surface-highlight": "226 45% 14%",

    "--destructive": "0 72% 51%",
    "--destructive-foreground": "0 0% 100%",

    "--border": "226 35% 20%",
    "--input": "226 35% 20%",

    /* 深色下的图表：把浅色那套**整体翻过来**（浅灰在最前），
       否则柱子的深灰压在近黑卡片上看不见。见 light 那份的详细说明。 */
    "--chart-1": "220 15% 92%",
    "--chart-2": "213 27% 84%",
    "--chart-3": "215 20% 65%",
    "--chart-4": "215 16% 47%",
    "--chart-5": "215 25% 35%",
    "--chart-grid": "226 30% 24%",
    "--chart-axis": "220 12% 65%",

    /* 画布块节点填充：亮于卡片一档，让节点在近黑画布上"浮"起来。
       见 light 那份的说明。 */
    "--canvas-node": "226 30% 16%",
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

/* ─────────────────────────────────────────────────────────────────────────
 * 用户外观偏好层（块个性化定制方案 §12.3，期③）
 *
 * 用户选一个预设色板 → 从 BRAND_HSL/APP_TOKENS 派生出整套覆写变量 →
 * 以高优先级 CSS 覆盖默认表（layout SSR 内联 + AppearanceSync 客户端同步）。
 *
 * 派生策略（Radix 思路的极简版）：
 *   - **色相旋转**：默认表里所有"蓝灰家族"（H∈[210,235]）的变量按
 *     dh = 目标色相 − 222 整体旋转；功能色（红/绿/黄，H=0/142/38）与
 *     非颜色值（radius）原样保留。这样结构中性色与品牌色保持同一色相
 *     家族（tokens.ts 顶注的设计原则），换色板是"整套换装"而不是
 *     "只有按钮换色"。
 *   - **饱和度倍率**（satMul）：玄墨这类近中性色板整体压饱和；
 *   - **亮度倍率**（lMul）：**只作用于品牌色阶**——青/绿这类高亮度色相
 *     在 L52% 上白字对比度只有 ~2.9:1（实测），必须整体压暗才守得住
 *     按钮白字的 AA；所以预设清单里不放青/绿（放了的都用 lMul 校过）。
 *
 * 对比度红线（verify/appearance.test.ts 逐色板断言）：
 *   - 白字 on --primary（600 档，承载按钮/文字）≥ 4.5:1；
 *   - 白字 on --brand（不承载正文，只有 Logo 圆点小图标）≥ 3:1。
 * ─────────────────────────────────────────────────────────────────────── */

/** 一个预设色板 = 对默认表的一次确定性变换。 */
export interface BrandPalette {
  id: string;
  label: string;
  /** 目标主色相（HSL H）。222 = 宇宙蓝（默认，恒等变换）。 */
  hue: number;
  /** 饱和度倍率（作用：品牌色阶 + 蓝灰家族结构色）。 */
  satMul: number;
  /** 亮度倍率（**只作用品牌色阶**，见顶部说明）。 */
  lMul: number;
}

export const DEFAULT_PALETTE_ID = "cosmos";

/** 预设色板（P1 只做预设，自由取色见方案 §10 的"不做"决定）。 */
export const APPEARANCE_PALETTES: BrandPalette[] = [
  { id: "cosmos", label: "宇宙蓝", hue: 222, satMul: 1, lMul: 1 },
  { id: "indigo", label: "靛蓝", hue: 245, satMul: 1, lMul: 1 },
  { id: "violet", label: "黛紫", hue: 268, satMul: 1, lMul: 1 },
  { id: "ember", label: "绛红", hue: 349, satMul: 1, lMul: 1 },
  { id: "ochre", label: "赭金", hue: 30, satMul: 0.9, lMul: 0.75 },
  { id: "graphite", label: "玄墨", hue: 220, satMul: 0.55, lMul: 0.94 },
];

/** 保留一位小数、去掉多余尾零：92 → "92"，39.6 → "39.6"。 */
function mul10(v: number, mul: number): number {
  return Math.round(v * mul * 10) / 10;
}

/** 对单个 HSL 分量串做色相旋转 + 饱和/亮度倍率（默认倍率 = 恒等变换）。 */
function rotateTriplet(t: string, dh: number, satMul: number, lMul = 1): string {
  const [h, s, l] = t.split(/\s+/).map((p) => parseFloat(p));
  const H = Math.round(((h + dh) % 360 + 360) % 360);
  const S = mul10(s, satMul);
  const L = mul10(l, lMul);
  return `${H} ${S}% ${L}%`;
}

/** 蓝灰家族判定：色相落在 210–235 的分量串参与旋转（功能色不参与）。 */
function isBlueFamily(t: string): boolean {
  const h = parseFloat(t.split(/\s+/)[0] ?? "");
  return h >= 210 && h <= 235;
}

/** 某色板的品牌 10 级色阶（默认色板 = 恒等变换，逐字符等于 BRAND_HSL）。 */
export function deriveBrandHsl(p: BrandPalette): Record<BrandStep, string> {
  const dh = p.hue - BRAND_HUE;
  const out = {} as Record<BrandStep, string>;
  for (const step of Object.keys(BRAND_HSL) as unknown as BrandStep[]) {
    out[step] = rotateTriplet(BRAND_HSL[step], dh, p.satMul, p.lMul);
  }
  return out;
}

/** 同一色阶的 hex 形式（喂不进 CSS 变量的位置：--loom-accent、色板预览小样）。 */
export function deriveBrandHex(p: BrandPalette): Record<BrandStep, string> {
  const hsl = deriveBrandHsl(p);
  const out = {} as Record<BrandStep, string>;
  for (const step of Object.keys(hsl) as unknown as BrandStep[]) out[step] = hslTripletToHex(hsl[step]);
  return out;
}

/**
 * 某色板的完整明暗覆写表：结构色旋转色相/压饱和，品牌驱动 token 用
 * 色阶精确换装（lMul 只在这里生效）。默认色板的输出 ≡ APP_TOKENS
 * （由测试锁定），但调用方对默认色板直接跳过注入（appearanceCss 返回 null）。
 */
/**
 * 表面系变量（大面积填色）与它们的饱和阻尼：在色相旋转之外**再压一档
 * 饱和**。同样的 S=40%，放在蓝灰上是"冷灰"，放到红/紫等色相上观感就是
 * "粉墙/紫墙"——大面积铺开会浓得喧宾夺主（用户实测反馈）。压到 40% 后
 * 各色相的底色都回到"带一丝色温的中性"档位。小面积元素（边框、次级
 * 文本、图表灰阶）不在此列——色相个性恰恰该留在它们身上。
 */
export const SURFACE_VARS: readonly string[] = [
  "--background",
  "--card",
  "--popover",
  "--surface-bar",
  "--canvas-node",
];

const SURFACE_SAT_DAMP = 0.4;

export function deriveAppearanceTokens(p: BrandPalette): {
  light: Record<string, string>;
  dark: Record<string, string>;
} {
  const dh = p.hue - BRAND_HUE;
  const brand = deriveBrandHsl(p);
  const map = (src: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(src).map(([k, v]) => {
        if (!isBlueFamily(v)) return [k, v];
        const rotated = rotateTriplet(v, dh, p.satMul);
        return [k, SURFACE_VARS.includes(k) ? rotateTriplet(rotated, 0, SURFACE_SAT_DAMP) : rotated];
      }),
    );
  const light = map(APP_TOKENS.light);
  const dark = map(APP_TOKENS.dark);
  // 品牌驱动 token 精确换装：--primary/--ring/--info 用 600（按钮白字档），
  // --brand 用 vivid（浅）/400（深，深色下提亮保对比的既有规律）。
  light["--primary"] = brand[600];
  light["--ring"] = brand[600];
  light["--info"] = brand[600];
  light["--brand"] = rotateTriplet(BRAND_VIVID, dh, p.satMul, p.lMul);
  dark["--primary"] = brand[600];
  dark["--ring"] = brand[600];
  dark["--brand"] = brand[400];
  // 工件预览的"选区跟随品牌色"那个变量（PREVIEW_TOKEN_DEFAULTS 里唯一
  // 跟随品牌的），也跟着换装——否则工件内选中色与应用聚焦环脱钩。
  light["--loom-accent"] = hslTripletToHex(brand[600]);
  return { light, dark };
}

/**
 * 色板覆写 CSS。选择器用 :not(...) 提权，保证**无论注入顺序**都压过
 * Tailwind addBase 的 `:root`/`.dark` 默认表（0-2-0 / 0-3-0 > 0-1-0）；
 * 两块之间靠特异性分胜负（html.dark 块更高），与顺序无关。
 * 默认色板返回 null——不注入任何 CSS，默认表就是最终真相。
 */
export function appearanceCss(paletteId: string): string | null {
  const p = APPEARANCE_PALETTES.find((x) => x.id === paletteId);
  if (!p || p.id === DEFAULT_PALETTE_ID) return null;
  const t = deriveAppearanceTokens(p);
  const block = (sel: string, vars: Record<string, string>) =>
    `${sel}{${Object.entries(vars)
      .map(([k, v]) => `${k}:${v}`)
      .join(";")}}`;
  return [
    block(":root:not([data-loom-default-palette])", t.light),
    block("html.dark:not([data-loom-default-palette])", t.dark),
  ].join("");
}

/* ─────────────────────────────────────────────────────────────────────────
 * 用户块偏好的调色板词汇表（块个性化定制方案 §3 规矩 3：只收 token 不收 hex）
 *
 * palette 条目 = 本表的键（brand-50…900 / neutral-0…900）。词汇表与
 * scene3d 的具名调色板（SCENE3D_PALETTE）刻意同名——用户偏好进提示词时
 * 写的就是这些名字，模型产出对象色也用这些名字，渲染端必然可解析。
 * ─────────────────────────────────────────────────────────────────────── */

export const PALETTE_TOKEN_HEX: Record<string, string> = {
  ...Object.fromEntries(Object.entries(BRAND_HEX).map(([step, hex]) => [`brand-${step}`, hex])),
  ...Object.fromEntries(Object.entries(NEUTRAL_HEX).map(([step, hex]) => [`neutral-${step}`, hex])),
};

/**
 * 校验并解析用户色板：非法条目直接滤掉（偏好层不信任存储内容，§8
 * last-write-wins 意味着旧版本/手改过的 json 可能混进坏值），全非法返回
 * null（调用方回落内置默认）。顺序即系列取色顺序。
 */
export function paletteHexFromIds(entries: unknown): string[] | null {
  if (!Array.isArray(entries)) return null;
  const out = entries
    .filter((e): e is string => typeof e === "string" && Boolean(PALETTE_TOKEN_HEX[e]))
    .map((e) => PALETTE_TOKEN_HEX[e]);
  return out.length > 0 ? out : null;
}

/**
 * 画板画布底色（docs/画板方案.md）：Excalidraw 的 viewBackgroundColor 与导出背景
 * 只吃 hex，吃不下 CSS 变量。它是"画布这张纸"，不是 UI 主题色——明暗模式都不翻转，
 * 深色模式下给用户看的仍是白纸，导出成 PNG 也保证白底（AI 更容易读清线稿）。
 * 颜色字面量只准出现在 tokens.ts，故放这里供渲染器引用。
 */
export const WHITEBOARD_CANVAS_BG = "#ffffff";
