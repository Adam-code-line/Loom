/**
 * 主题色 —— 全项目唯一来源（Single Source of Truth）。
 *
 * 为什么要有这个文件：
 *   主题色原本散落在五个地方：`app/globals.css` 的 `--primary` / `--brand`、
 *   `tailwind.config.ts` 的阴影墨水色、页面区块的 `--loom-*` 默认值、
 *   以及自绘图的示例色。
 *   改一次品牌色要同步改五处，漏改还不会报错——只会在界面上留下两个"看起来都像
 *   品牌色的蓝"。现在所有颜色都从这一份色阶派生：
 *
 *     1. `tailwind.config.ts` —— 通过 `addBase` 插件把下面的变量表原样写进 `:root` / `.dark`，
 *        并把 `brand` 加进配色表（于是有了 `bg-brand` / `text-brand` / `ring-brand`）。
 *     2. `app/globals.css` —— 只保留结构与效果（圆角、灰阶层级、blur、渐变），不再写颜色字面量。
 *     3. 页面区块的 `--loom-*` 默认值同样来自这里（见 `PREVIEW_TOKEN_DEFAULTS`）。
 *     4. 图表 / 自绘图的灰阶也在这里（见 `NEUTRAL_HEX`），渲染器只引用不写字面量。
 *
 * 为什么默认表是"赭金"（2026-12-03 定案；2026-12-21 起无偏好默认外观改玄墨）：
 *   品牌色相 30°（赭金/赭石家族）。织机隐喻里布是素麻（暖亚麻纸）、线是金线，
 *   墨色取与布面同色温的赭金——"金线织进麻布"，整套界面一个暖调。
 *   早期品牌是靛蓝 232°；靛蓝墨压进暖麻布会分裂成两个色温，用户实测反馈
 *   偏好里的赭金与织布配色更贴合，遂把赭**金转正为默认表/恒等色板**——靛蓝退回
 *   为可选预设（APPEARANCE_PALETTES / 期③色板体系原样保留）。
 *   2026-12-21 公网部署后用户拍板**无外观偏好默认玄墨**：赭金仍是默认表/恒等
 *   色板（BASE_PALETTE_ID，不产生覆写 CSS），匿名页与新用户由 SSR / 客户端注入
 *   玄墨覆写 CSS（DEFAULT_PALETTE_ID）；显式选赭金 = 清空覆写回落默认表。
 *   背景（素麻布面 / 夜织夜色）刻意比品牌色**安静**：金比蓝亮得多，同样
 *   饱和度的金色大面积铺开会"浓"，所以表面系的饱和度压得比靛蓝时代更低
 *   ——品牌金只留给"有形的那一层"（按钮、聚焦环、线与图表）。
 *
 * 为什么同时提供 HSL 与 hex 两份：
 *   - HSL 分量（`30 64% 37%`）用于 CSS 变量，这样才能写出半透明：
 *     `hsl(var(--primary) / 0.2)`。
 *   - hex 用于吃不下 CSS 变量的地方：SVG 属性（自绘图块）、页面区块的 `--loom-*`、
 *     主题色卡、提示词里的示例色。
 *   两份由同一份 HSL 推导（`hslTripletToHex`），所以永远不会失配。
 *
 * 使用规范（沿用原有的克制原则）：
 *   - 只用在"必要位置"：主 CTA、聚焦环、链接 hover、Logo 圆点、选区。
 *   - 装饰性位置（卡片底、徽章、图标容器、图表数据系列）一律用中性灰阶，禁止滥用。
 *   - 需要新颜色时，先想清楚它属于哪一类：品牌色 → `BRAND_HSL`，中性 → `NEUTRAL_HEX`，
 *     功能色（成功 / 警告 / 错误）→ 下面的 `APP_TOKENS`。不要就地写一个新的色值。
 */

/** 品牌色相（HSL 的 H）。改这一个数字，整套主题色会跟着偏暖或偏冷。 */
export const BRAND_HUE = 30;

/**
 * 外观色板变更事件：`AppearanceSync` 换上新的覆写 CSS 后派发。
 * Canvas 组件（首页织机 / 知识织锦）吃不到 CSS 变量，必须监听后重读变量重绘；
 * 纯 CSS 组件会由变量自动换装，无需监听。
 */
export const APPEARANCE_CHANGE_EVENT = "loom:appearance-change";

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
 * 赭金色阶（HSL 分量，形如 `H S% L%`，不带 `hsl()` 包装）。
 * 写法与 `globals.css` 里的其它变量一致，所以可以直接 `hsl(var(--x))`。
 */
export const BRAND_HSL: Record<BrandStep, string> = {
  50: "36 86% 94%",
  100: "35 82% 86%",
  200: "34 78% 75%",
  300: "32 74% 62%",
  400: "31 70% 48%",
  500: "31 68% 43%",
  /**
   * 主色（赭金墨）：按钮底 / 聚焦环 / 选区。与白字对比度 **5.22:1**（过 AA）。
   * 亮度压在 37% 是两组对比度共同倒推出来的：白字要 ≥4.5:1（按钮），
   * 同时链接文字（text-primary）压在素麻布面上也要 ≥4.5:1（实测 4.74:1）——
   * 金比蓝亮得多，同样的 L52% 会先掉链接这一头。"更亮"由 BRAND_VIVID 承担。
   */
  600: "30 64% 37%",
  700: "29 62% 31%",
  800: "28 58% 25%",
  900: "27 54% 20%",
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
 * 用在 SVG 属性、页面区块变量、色卡等"喂不进 CSS 变量"的位置。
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
 * 鲜明品牌色（"赭金"标识本体）—— 与 `--primary` **刻意取不同值**。
 *
 * 为什么要分两个：
 *   `--primary` 要承载白字（按钮底），亮度被对比度约束在 37%，看起来偏稳；
 *   `--brand` 用在 Logo、渐变、光晕、织线这些**不承载正文**的位置，
 *   可以用更亮更饱和的一档（44% / S72%），让界面真的"亮起来"。
 *   合并成一个值只能二选一：取亮的按钮字发虚，取稳的整体发灰。
 *
 * 分工依据的是 `tokens.ts` 里原本就有的语义区分：
 *   `--primary` 回答"主操作是什么"，`--brand` 回答"Loom 是谁"。
 */
export const BRAND_VIVID = "31 72% 44%";

/**
 * 中性灰阶（slate 色阶）的 hex 形式。
 *
 * 图表与自绘图的数据系列不跟品牌色走（用 `--chart-*` 的赭调暖灰阶），
 * 这里的 slate 档用于页面区块默认值等结构性位置。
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
 * 阴影用的"墨水色"（HSL 分量，暖褐墨——与素麻布面同一色温）。
 * 为什么不复用 `--foreground`：深色模式下 `--foreground` 会变浅，阴影会变成一层发光的白，
 * 而卡片阴影在任何模式下都应该是一层"压暗"。所以它是一个独立的常量。
 */
export const SHADOW_INK = "28 40% 10%";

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
    /* ── 素麻（浅色）：暖亚麻纸感 ──
       底色不是纯白也不是冷灰，而是带一点阳光的亚麻布：H 40、S 33%、L 95%。
       三档从暗到亮：background(95%) → card(97.5%) → surface-highlight(100%)，
       卡片浮在布面上形成层次，最亮的一档留给顶部高光那道"光从上面来"。

       暖底会把"冷灰文字"衬得发脏，所以前景/次要文本也一并换成暖墨：
       正文 30° 深褐黑，次要文本 32° 中褐灰（对布面 ~5:1，过 AA）。
       品牌墨色（赭金 30°）与布面同色温——"金线织进麻布"，不再有双色温打架。 */
    "--background": "40 33% 95%",
    "--foreground": "30 22% 12%",
    "--card": "40 42% 97.5%",
    "--card-foreground": "30 22% 12%",
    "--popover": "40 42% 97.5%",
    "--popover-foreground": "30 22% 12%",

    /* 主题色：赭金墨。仅用于主 CTA、聚焦环、链接 hover、Logo 圆点、选区。
       装饰性位置（卡片背景、徽章、icon 容器）一律改用布面/墨色，禁止滥用。 */
    "--primary": BRAND_HSL[600],
    "--primary-foreground": "0 0% 100%",
    "--ring": BRAND_HSL[600],

    /* 品牌色：比 --primary 更亮一档（见 BRAND_VIVID 的说明）。
       仅供 bg-brand / text-brand / 渐变 / 光晕 / 织线这类"品牌标识"位置使用；
       语义上它回答"Loom 是谁"，--primary 回答"主操作是什么"。
       --brand-foreground 只用于 Logo 圆点里的小图标，不承载正文。 */
    "--brand": BRAND_VIVID,
    "--brand-foreground": "0 0% 100%",

    /* 中性布面档：标题栏 / 底栏 / 徽章 / 次要文本。
       比 --background 略深一档，让"标题框"在麻布底上能自然分离出来。 */
    "--secondary": "38 22% 90%",
    "--secondary-foreground": "30 22% 12%",
    "--muted": "38 22% 90.5%",
    /* 对布面约 5:1；它是最接近"掉出 AA"的那一个，调底色时跟着压。 */
    "--muted-foreground": "32 10% 41%",
    "--accent": "38 22% 90.5%",
    "--accent-foreground": "30 22% 12%",

    /* 顶栏/底栏专用：介于背景与 secondary 之间的一道浅麻色，
       配合 backdrop-blur 呈现"悬浮工具条"的质感。 */
    "--surface-bar": "40 30% 96.5%",

    /* body 顶部高光的起始色：纯白过渡到背景色，给布面一点光线感。
       它是一条刻意不做彩色的渐变，所以两套模式用同一个值。 */
    "--surface-highlight": "0 0% 100%",

    /* 功能色：与品牌色无关，各自独立。 */
    "--destructive": "0 84% 60%",
    "--destructive-foreground": "0 0% 100%",
    "--success": "142 71% 45%",
    "--warning": "38 92% 50%",
    "--info": BRAND_HSL[600],

    /* 织机三色（方案 §1.3）：
       --thread   线：梭子/缝合线/选中押金——织机隐喻里"正在穿的那根线"，
                  随色板旋转换色温（换主题时梭标与缝合线一起换装）；
       --warp     经线：浅色下是主题色的竖线纹理，随色板旋转（换的是"线"）；
       --cloth-line 布纹线：织物经纬的极浅交叉纹，只在 .cloth-surface 工具里用。 */
    "--thread": "36 82% 40%",
    "--warp": "30 26% 78%",
    "--cloth-line": "35 20% 88%",

    /* 边框跟着布面压一档暖褐。 */
    "--border": "35 16% 85%",
    "--input": "35 16% 85%",
    /* 遮罩（Dialog/AlertDialog 的 scrim）：暖墨而不是纯黑，
       压在麻布上像一层深色纱，不显脏。 */
    "--scrim": "30 30% 8%",
    "--radius": "0.75rem",

    /* 图表（ChartBlock / CanvasBlock）：
       数据系列用**赭调暖灰阶**（低饱和、带一丝赭金墨意），不上品牌色——
       避免跟主 CTA 抢注意力；但**必须是变量而不是常量**：浅色底上用深灰
       （越深越突出），深色底上用浅灰。写成常量时深色模式下的柱子是接近黑
       的深灰，压在近黑卡片上等于看不见。
       --chart-grid 网格线、--chart-axis 轴标签同理。
       注意：var() 的回退值要写成 HSL 分量（"30 26% 15%"）而不是 hex，
       否则 hsl(var(--chart-1, #0F172A)) 会解析失败。 */
    "--chart-1": "28 26% 15%",
    "--chart-2": "30 16% 31%",
    "--chart-3": "28 10% 48%",
    "--chart-4": "30 12% 66%",
    "--chart-5": "30 20% 84%",
    "--chart-grid": "30 18% 91%",
    "--chart-axis": "28 8% 50%",

    /* 知识图谱（WikiGraph 2D / 3D）专用色板。
       为什么不复用 `--chart-*`：图表色阶是给柱状/面积图排的**顺序色阶**
       （越往后越浅），浅档挨着深档用没问题；但图谱给每种节点类型各分一档，
       两端档在任何一套模式下都必然有一端贴住画布底——浅色下 chart-4(66%)
       对布面只有 ~2:1，chart-grid(91%) 约 1.1:1，等于隐形（2026-12-24 实测）。
       这里改成两套模式各自"整体落在画布底的反差侧"，保证任意一档对
       `--graph-canvas` 都够得着（守卫 verify/wiki-graph-legend.test.ts 断言
       节点/边/标签 ≥ 2.5:1）。区分同时靠色相、半径、线宽与线型，不只靠明度。 */
    "--graph-canvas": "38 22% 90%",
    "--graph-node-topic": "28 30% 20%",
    "--graph-node-index": "28 16% 36%",
    "--graph-node-doc": "30 12% 47%",
    "--graph-node-draft": "30 16% 54%",
    /* 虚拟节点（待生成主题 / 未归档）：虚线空心圆的描边色。 */
    "--graph-node-virtual": "30 10% 50%",
    /* 节点描边：亮色下压深一档，让 4px 小点也有硬边（小尺寸下决定可读性）。 */
    "--graph-node-outline": "28 25% 16%",
    "--graph-edge-strong": "28 26% 26%",
    "--graph-edge-flow": "28 34% 16%",
    "--graph-edge-weak": "30 16% 40%",
    "--graph-edge-faint": "30 10% 50%",
    "--graph-label": "28 14% 28%",

    /* 画布块（AI 示意图）的节点填充。
       提示词教模型用变量上色，但模型常写死黑/白，或照旧示例写出一个不存在的
       变量——fill 无效时 SVG 会回落成纯黑，浅色模式下黑块再叠黑字直接没法看。
       渲染层（CanvasBlock.normalizeColor）把这类值归一化到这里：
       浅色下浅麻底 + 深描边，深色下亮一档的暖黑底 + 浅描边，明暗都保得住对比度。 */
    "--canvas-node": "40 25% 96%",

    /* 代码块表面（编辑面 / 只读面 / 对话流共用）。
       代码块刻意保持"深色代码面"的行业惯例——不跟随页面底色反转：
       浅色主题下也是一块安静的暖黑，深色主题下比卡片再暗一档。
       四个变量覆盖容器、描边、正文与弱化文本（语言 pill / 操作按钮），
       颜色只在这里定义，globals.css 与 CodeBlock 组件只引用。 */
    "--code-surface": "30 18% 11%",
    "--code-surface-border": "30 12% 20%",
    "--code-text": "40 20% 92%",
    "--code-muted": "30 10% 62%",

    /* 语法高亮 token（shiki 主题只引用这些变量，见 lib/code-highlight.ts）。
       代码面恒为深色，所以明暗两套用同一组值；色相全部压暖，
       避免冷紫/冷蓝在麻布与夜色里"跳出来"。 */
    "--code-syntax-comment": "30 10% 48%",
    "--code-syntax-keyword": "350 55% 72%",
    "--code-syntax-string": "95 32% 66%",
    "--code-syntax-number": "38 70% 68%",
    "--code-syntax-function": "35 68% 70%",
    "--code-syntax-type": "178 32% 66%",
    "--code-syntax-variable": "40 20% 86%",
    "--code-syntax-punct": "30 12% 60%",
    "--code-syntax-tag": "22 60% 70%",
    "--code-syntax-invalid": "0 62% 68%",
  },

  dark: {
    /**
     * ── 夜织（深色）：暖夜 ──
     * 背景近乎纯黑，只带一丝暖（饱和 16% 但亮度只有 5%）——"背景不要那么浓"。
     *
     * 为什么不整屏深棕：金比蓝亮得多，同样的饱和在暖色相上大面积铺开
     * 观感会"浓"得多。所以表面系（背景/卡片/灰阶面）的饱和度压得比靛蓝
     * 时代低一档（12–16% vs 28–40%），把赭金留给"有形的那一层"：卡片、
     * 工具栏、边框、品牌组件与金线。层次从下往上逐渐变亮：
     * 背景(5%) → 工具栏(8%) → 卡片(10%) → 次级(15%) → 边框(20%)。
     * 文字换暖米色（40° 浅亚麻），与夜色同调。
     */
    "--background": "30 16% 5%",
    "--foreground": "40 18% 92%",
    /* 卡片 / 弹层：暖黑。它们浮在夜色上，是界面里的"实体"。 */
    "--card": "30 12% 10%",
    "--card-foreground": "40 18% 92%",
    "--popover": "30 12% 10%",
    "--popover-foreground": "40 18% 92%",

    /* 深色下主色不变：它处在中间明度（37%），
       对白字有 5.22:1，对深底也足够显眼，不必为暗色调一套新值。 */
    "--primary": BRAND_HSL[600],
    "--primary-foreground": "0 0% 100%",
    "--ring": BRAND_HSL[600],
    /**
     * 品牌色**比浅色档更亮一档**：BRAND_VIVID（44%）在浅底上够用，压到
     * 夜空黑 / 暖黑卡片上却只有 ~3.3:1——小字（徽章、链接、eyebrow）
     * 会掉出 AA。提到 400 这一档（48%）后是 3.2:1 白字 / 5.7:1 对卡片。
     *
     * 这是深色模式的普遍规律：底变暗之后，强调色要提亮才能维持同样的
     * 对比度。Logo、光晕、星点同样受益。
     */
    "--brand": BRAND_HSL[400],
    "--brand-foreground": "0 0% 100%",

    "--secondary": "30 14% 15%",
    "--secondary-foreground": "40 18% 92%",
    "--muted": "30 14% 15%",
    "--muted-foreground": "38 10% 64%",
    "--accent": "30 14% 15%",
    "--accent-foreground": "40 18% 92%",
    "--surface-bar": "30 14% 8%",
    /* 顶部高光**必须**在这里覆写：它在 :root 里是纯白，给浅色底充当
       "光从上面来"的那一笔；深色下沿用就会在页面顶部平白出现一条白色渐变。
       取比背景略亮一档的同色相值：保留"上面更亮"的层次，但不引入白色。 */
    "--surface-highlight": "30 12% 14%",

    "--destructive": "0 72% 51%",
    "--destructive-foreground": "0 0% 100%",
    /* 功能色在深色下同样要有值：成功/警告的状态点、提示条都依赖它们；
       缺失时 hsl(var(--success)) 会解析失败，状态点在夜色里直接消失。 */
    "--success": "142 62% 48%",
    "--warning": "38 88% 58%",
    "--info": BRAND_HSL[600],

    /* 织机三色（深色档）：织线提亮成"发光的梭"，经线压暗成夜里的主题色线。 */
    "--thread": "42 92% 62%",
    "--warp": "30 20% 24%",
    "--cloth-line": "30 12% 16%",

    "--border": "30 14% 20%",
    "--input": "30 14% 20%",
    /* 遮罩：夜织下比背景更深的暖黑。 */
    "--scrim": "30 20% 2%",

    /* 深色下的图表：把浅色那套**整体翻过来**（浅灰在最前），
       否则柱子的深灰压在近黑卡片上看不见。见 light 那份的详细说明。 */
    "--chart-1": "30 16% 88%",
    "--chart-2": "30 12% 76%",
    "--chart-3": "28 10% 60%",
    "--chart-4": "30 14% 42%",
    "--chart-5": "30 20% 28%",
    "--chart-grid": "30 22% 22%",
    "--chart-axis": "30 12% 62%",

    /* 深色下的图谱色板：与浅色那份**反向整体翻过来**（节点从亮到暗、
       边从浅到深），保证任意一档对夜色画布都够得着。见 light 那份的说明。 */
    "--graph-canvas": "30 10% 12%",
    "--graph-node-topic": "40 18% 88%",
    "--graph-node-index": "38 14% 74%",
    "--graph-node-doc": "34 12% 62%",
    "--graph-node-draft": "32 12% 52%",
    "--graph-node-virtual": "34 10% 60%",
    "--graph-node-outline": "40 16% 90%",
    "--graph-edge-strong": "40 14% 80%",
    "--graph-edge-flow": "40 22% 92%",
    "--graph-edge-weak": "38 12% 68%",
    "--graph-edge-faint": "36 10% 54%",
    "--graph-label": "40 12% 84%",

    /* 画布块节点填充：亮于卡片一档，让节点在夜色画布上"浮"起来。
       见 light 那份的说明。 */
    "--canvas-node": "30 16% 16%",

    /* 代码块表面（深色）：比浅色那套再收一档，仍与暖夜同色温，
       避免在近黑背景上出现一块"纯黑贴纸"。见 light 那份的说明。 */
    "--code-surface": "30 14% 8%",
    "--code-surface-border": "30 12% 20%",
    "--code-text": "40 18% 90%",
    "--code-muted": "30 10% 60%",

    /* 语法高亮 token：代码面恒为深色，与 light 那份同值。 */
    "--code-syntax-comment": "30 10% 48%",
    "--code-syntax-keyword": "350 55% 72%",
    "--code-syntax-string": "95 32% 66%",
    "--code-syntax-number": "38 70% 68%",
    "--code-syntax-function": "35 68% 70%",
    "--code-syntax-type": "178 32% 66%",
    "--code-syntax-variable": "40 20% 86%",
    "--code-syntax-punct": "30 12% 60%",
    "--code-syntax-tag": "22 60% 70%",
    "--code-syntax-invalid": "0 62% 68%",
  },
};

/**
 * 页面区块（hero / features / cta …）的语义 Token 默认值 —— 也就是"中性灰"主题本身。
 *
 * 这些变量描述的是**区块内容**，不是 Loom 应用界面。白名单区块只引用它们，
 * 因此新增区块会自动跟随。
 *
 * 为什么默认值要在这里：
 *   区块可以渲染在对话流 / 文档页里（没有独立的 CSS 作用域兜底），
 *   所以父文档必须有一份同名默认值 → 由 Tailwind 的 `addBase` 写进 `:root`。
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
  /* 选区高亮：唯一一个"跟随品牌色"的区块变量 ——
     选中边框与应用的聚焦环是同一件事，颜色必须一致。 */
  "--loom-accent": BRAND_HEX[600],
};

/**
 * 交给 Tailwind `addBase` 的完整变量表 —— 也就是最终写进页面的那份。
 *
 * 应用变量与区块变量挂在同一处，是因为二者都必须存在于父文档：
 * 应用界面本身要用 `--primary` 等；而页面区块直接渲染在父文档中，
 * 所以父文档也必须持有同名同值的 `--loom-*` 默认值。
 *
 * `.dark` 刻意不覆盖 `--loom-*`：区块长什么样由它自己的语义变量决定，
 * 不应该被应用界面的明暗模式牵着走（两件事没有必然联系）。
 */
export function baseCssVars(): Record<string, Record<string, string>> {
  /* --logo：Logo 固定用色（玄墨）——跟随明暗换档，不随用户色板旋转。
     色板覆写 CSS 刻意不含它，换色板时原样保留（见 logoBrandHsl）。 */
  const logo = logoBrandHsl();
  return {
    ":root": { ...APP_TOKENS.light, ...PREVIEW_TOKEN_DEFAULTS, "--logo": logo.light },
    ".dark": { ...APP_TOKENS.dark, "--logo": logo.dark },
  };
}

/* ─────────────────────────────────────────────────────────────────────────
 * 用户外观偏好层（块个性化定制方案 §12.3，期③）
 *
 * 用户选一个预设色板 → 从 BRAND_HSL/APP_TOKENS 派生出整套覆写变量 →
 * 以高优先级 CSS 覆盖默认表（layout SSR 内联 + AppearanceSync 客户端同步）。
 *
 * 派生策略（Radix 思路的极简版）：
 *   - **按名单旋转**：默认表里"跟随品牌"的变量显式列入 LIGHT_ROTATE_VARS /
 *     DARK_ROTATE_VARS，按 dh = 目标色相 − 30 整体旋转。为什么不再用"色相
 *     落点"判定（旧实现 isBlueFamily）：赭金转正后品牌色相（30°）与素麻
 *     布面（35–42°）、暖墨文字（30°）撞在同一段色相区间，色相区间已经
 *     分不开"该换的墨"与"不该换的布"——名单是唯一可靠的边界。
 *   - 素麻布面（背景/卡片/文字/边框/布纹）不在浅色名单 → **换色板只换
 *     "墨与线"（品牌/图表/经线），布面保持亚麻底色**；夜织的深色表面
 *     在深色名单 → 随色板整体换夜色。
 *   - **饱和度倍率**（satMul）：玄墨这类近中性色板整体压饱和；
 *   - **亮度倍率**（lMul）：**只作用于品牌色阶**——青/绿这类高亮度色相
 *     在按钮档上白字对比度只有 ~2.9:1（实测），必须整体压暗才守得住
 *     按钮白字的 AA；所以预设清单里不放青/绿（放了的都用 lMul 校过）。
 *
 * 对比度红线（verify/appearance.test.ts 逐色板断言）：
 *   - 白字 on --primary（600 档，承载按钮/文字）≥ 4.5:1；
 *   - 白字 on --brand（不承载正文，只有品牌图形/圆点徽记）≥ 3:1。
 *
 * Logo 例外：`--logo` 固定取玄墨色板的品牌档（见下方 logoBrandHsl），
 * 不进入任何旋转名单、也不出现在覆写 CSS 里——换色板只换界面语气，
 * 那枚墨章不变。
 * ─────────────────────────────────────────────────────────────────────── */

/** 一个预设色板 = 对默认表的一次确定性变换。 */
export interface BrandPalette {
  id: string;
  label: string;
  /** 目标主色相（HSL H）。30 = 赭金（恒等基表色板）。 */
  hue: number;
  /** 饱和度倍率（作用：品牌色阶 + 白名单里的结构色）。 */
  satMul: number;
  /** 亮度倍率（**只作用品牌色阶**，见顶部说明）。 */
  lMul: number;
}

/**
 * 恒等色板：默认 CSS 表（BRAND_HSL / APP_TOKENS）本身就是赭金手调表，
 * 它不产生任何覆写 CSS（appearanceCss → null）；显式选它 = 清空覆写回落默认表。
 */
export const BASE_PALETTE_ID = "ochre";

/**
 * 站点默认色板（无外观偏好 / 匿名页 / 偏好值非法时的回落）——玄墨（2026-12-21 拍板）。
 * 它和其余可选色板一样由 appearanceCss 生成覆写，由 root layout SSR 与
 * AppearanceSync 客户端按缺省色板注入（两端共用一个口径，见 resolveAppearanceCss）。
 */
export const DEFAULT_PALETTE_ID = "graphite";

/** 预设色板（P1 只做预设，自由取色见方案 §10 的"不做"决定）。 */
export const APPEARANCE_PALETTES: BrandPalette[] = [
  { id: "ochre", label: "赭金", hue: 30, satMul: 1, lMul: 1 },
  { id: "cosmos", label: "靛蓝", hue: 232, satMul: 1, lMul: 1 },
  { id: "indigo", label: "群青", hue: 245, satMul: 1, lMul: 1 },
  { id: "violet", label: "黛紫", hue: 268, satMul: 1, lMul: 1 },
  { id: "ember", label: "绛红", hue: 349, satMul: 1, lMul: 1 },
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

/**
 * 浅色"换墨"名单：只有这些变量跟随色板旋转。
 * 素麻布面（背景/卡片/文字/边框）不在其中——布面恒为亚麻色；
 * 织线（--thread）、经线（--warp）、布纹线（--cloth-line）随色板换色温。
 * 品牌驱动 token（--primary/--ring/--brand/--info/--loom-accent）不在此列：
 * 它们由 deriveAppearanceTokens 用目标色阶**精确覆写**，不靠旋转。
 */
const LIGHT_ROTATE_VARS: readonly string[] = [
  "--thread",
  "--warp",
  "--cloth-line",
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
  "--chart-grid",
  "--chart-axis",
  /* 图谱的节点/边/标签同属"墨与线"，随色板换色温；
     画布底是布面，浅色下不换（见 DARK_ROTATE_VARS）。 */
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
];

/**
 * 深色"换夜"名单：在浅色名单之外，夜织的表面与结构色也随色板换色温
 * （表面系另有饱和阻尼，见 SURFACE_VARS）。暖米文字不换。
 */
const DARK_ROTATE_VARS: readonly string[] = [
  ...LIGHT_ROTATE_VARS,
  "--background",
  "--card",
  "--popover",
  "--secondary",
  "--muted",
  "--accent",
  "--surface-bar",
  "--surface-highlight",
  "--border",
  "--input",
  "--scrim",
  "--canvas-node",
  "--graph-canvas",
];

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
 * 表面系变量（大面积填色）与它们的饱和阻尼：在色相旋转之外**再压一档
 * 饱和**。素麻的暖表面不在浅色名单里，不参与旋转（布面恒为亚麻色）；
 * 这条规则实际作用于**夜织的深色表面**——换个红/紫色板时，整片夜色
 * 跟着换色温是刻意的，但同样的饱和大面积铺开观感会"浓"得喧宾夺主
 * （用户实测反馈：背景不要那么浓）。复用暖金底时阻尼让夜色始终停在
 * "带一丝色温的深底"档位。小面积元素（边框、经线、图表灰阶）不在此列
 * ——色相个性恰恰该留在它们身上。
 */
export const SURFACE_VARS: readonly string[] = [
  "--background",
  "--card",
  "--popover",
  "--surface-bar",
  "--canvas-node",
  "--graph-canvas",
];

const SURFACE_SAT_DAMP = 0.4;

export function deriveAppearanceTokens(p: BrandPalette): {
  light: Record<string, string>;
  dark: Record<string, string>;
} {
  const dh = p.hue - BRAND_HUE;
  const brand = deriveBrandHsl(p);
  const map = (src: Record<string, string>, rotateVars: readonly string[]) =>
    Object.fromEntries(
      Object.entries(src).map(([k, v]) => {
        if (!rotateVars.includes(k)) return [k, v];
        const rotated = rotateTriplet(v, dh, p.satMul);
        return [k, SURFACE_VARS.includes(k) ? rotateTriplet(rotated, 0, SURFACE_SAT_DAMP) : rotated];
      }),
    );
  const light = map(APP_TOKENS.light, LIGHT_ROTATE_VARS);
  const dark = map(APP_TOKENS.dark, DARK_ROTATE_VARS);
  // 品牌驱动 token 精确换装：--primary/--ring/--info 用 600（按钮白字档），
  // --brand 用 vivid（浅）/400（深，深色下提亮保对比的既有规律）。
  light["--primary"] = brand[600];
  light["--ring"] = brand[600];
  light["--info"] = brand[600];
  light["--brand"] = rotateTriplet(BRAND_VIVID, dh, p.satMul, p.lMul);
  dark["--primary"] = brand[600];
  dark["--ring"] = brand[600];
  dark["--brand"] = brand[400];
  // 区块的"选区跟随品牌色"那个变量（PREVIEW_TOKEN_DEFAULTS 里唯一
  // 跟随品牌的），也跟着换装——否则区块内选中色与应用聚焦环脱钩。
  light["--loom-accent"] = hslTripletToHex(brand[600]);
  return { light, dark };
}

/**
 * Logo 固定用色 —— 玄墨（graphite）色板的品牌档，不随用户色板旋转。
 *
 * Logo 是项目身份标识，不是"当前色板的强调色"：用户换色板换的是界面语气
 * （按钮 / 聚焦环 / 织线 / 图表），那枚墨章留在同一个色温上。明暗规律与
 * `--brand` 一致（浅色 vivid、深色 400）——即"如果选了玄墨，Logo 本来会是
 * 什么色"；由色板派生而不是手写 hex，色板定义改了它自动跟着改。
 * 消费方：baseCssVars 注入 `--logo`（Logo.tsx 的 fill）。
 */
export function logoBrandHsl(): { light: string; dark: string } {
  const tokens = deriveAppearanceTokens(
    APPEARANCE_PALETTES.find((p) => p.id === "graphite")!,
  );
  return { light: tokens.light["--brand"], dark: tokens.dark["--brand"] };
}

/**
 * 色板覆写 CSS。选择器用 :not(...) 提权，保证**无论注入顺序**都压过
 * Tailwind addBase 的 `:root`/`.dark` 默认表（0-2-0 / 0-3-0 > 0-1-0）；
 * 两块之间靠特异性分胜负（html.dark 块更高），与顺序无关。
 * 恒等色板（赭金）返回 null——不注入任何 CSS，默认表就是最终真相。
 */
export function appearanceCss(paletteId: string): string | null {
  const p = APPEARANCE_PALETTES.find((x) => x.id === paletteId);
  if (!p || p.id === BASE_PALETTE_ID) return null;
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

/**
 * 偏好里的 palette 值 → 生效的覆写 CSS（客户端 AppearanceSync 与服务端
 * getAppearanceCssFor 共用同一个口径）：
 *   - 已知色板 → appearanceCss(id)（恒等色板赭金 = null，走默认表）；
 *   - 缺省 / 非字符串 / 未知色板 → 站点默认色板（玄墨）的覆写。
 */
export function resolveAppearanceCss(paletteId: unknown): string | null {
  const known =
    typeof paletteId === "string" && APPEARANCE_PALETTES.some((p) => p.id === paletteId);
  return appearanceCss(known ? (paletteId as string) : DEFAULT_PALETTE_ID);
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
 * 画板画布底色（docs/02-3D与世界块/画板方案.md）：Excalidraw 的 viewBackgroundColor 与导出背景
 * 只吃 hex，吃不下 CSS 变量。它是"画布这张纸"，不是 UI 主题色——明暗模式都不翻转，
 * 深色模式下给用户看的仍是白纸，导出成 PNG 也保证白底（AI 更容易读清线稿）。
 * 颜色字面量只准出现在 tokens.ts，故放这里供渲染器引用。
 */
export const WHITEBOARD_CANVAS_BG = "#ffffff";
