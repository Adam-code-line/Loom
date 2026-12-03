import type { Config } from "tailwindcss";
import plugin from "tailwindcss/plugin";

import { baseCssVars, SHADOW_INK } from "./src/lib/theme/tokens";

/**
 * 设计变量（品牌色 / 灰阶 / 圆角）不在这个文件里定义，也不在 `globals.css` 里定义，
 * 而是集中在 `src/lib/theme/tokens.ts` —— 它是全项目唯一的颜色来源。
 * 这里只做两件事：把 token 表翻成 CSS 变量、把变量接进 Tailwind 的配色表。
 */
const config: Config = {
  darkMode: ["class"],
  content: [
    "./src/app/**/*.{ts,tsx}",
    "./src/components/**/*.{ts,tsx}",
    "./src/lib/**/*.{ts,tsx}",
    "./extensions/**/*.{ts,tsx}",
    "./themes/**/*.{ts,tsx}",
  ],
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: { "2xl": "1400px" },
    },
    extend: {
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        surface: {
          bar: "hsl(var(--surface-bar))",
        },
        /* 品牌色：与 --primary 同源（同一个色阶步进），但语义不同。
           bg-brand 表示"这是 Loom 的标识"，bg-primary 表示"这是主操作"。
           两者都不允许在别处再写一份色值。 */
        brand: {
          DEFAULT: "hsl(var(--brand))",
          foreground: "hsl(var(--brand-foreground))",
        },
        /* 织机三色（方案 §1.3）：金线 / 经线 / 布纹线。
           带 <alpha-value> 才能用 bg-warp/40 这类透明度修饰；
           用法示例：border-thread（缝合线）、bg-warp（经线纹理）、
           text-thread（梭标）。含义见 tokens.ts 的 APP_TOKENS。 */
        thread: "hsl(var(--thread) / <alpha-value>)",
        warp: "hsl(var(--warp) / <alpha-value>)",
        "cloth-line": "hsl(var(--cloth-line) / <alpha-value>)",
        /* 浮层遮罩（Dialog / AlertDialog）：bg-scrim/50 */
        scrim: "hsl(var(--scrim) / <alpha-value>)",
        /* 功能色（tokens.ts 已定义，这里接进 Tailwind）：
           text-success / bg-destructive 等。语义各自独立，不并入品牌色系。 */
        success: "hsl(var(--success) / <alpha-value>)",
        warning: "hsl(var(--warning) / <alpha-value>)",
        info: "hsl(var(--info) / <alpha-value>)",
      },
      boxShadow: {
        /* 浮在灰白底上的卡片阴影：更柔、更收敛，避免"脏灰"。
           墨水色取自 token（SHADOW_INK），因为阴影在任何模式下都必须"压暗"，
           不能跟着 --foreground 在深色模式下反过来变成一层白光。 */
        panel: `0 1px 2px 0 hsl(${SHADOW_INK} / 0.04), 0 1px 3px 0 hsl(${SHADOW_INK} / 0.06)`,
        "panel-lg": `0 1px 2px 0 hsl(${SHADOW_INK} / 0.05), 0 12px 32px -12px hsl(${SHADOW_INK} / 0.14)`,
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      fontFamily: {
        sans: [
          "var(--font-inter)",
          "Inter",
          "PingFang SC",
          "Microsoft YaHei",
          "Noto Sans SC",
          "ui-sans-serif",
          "system-ui",
          "sans-serif",
        ],
        mono: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "monospace"],
      },
      /* 小字号档（方案 §2.3）：10px/11px 在界面上大量出现（徽章、eyebrow、
         快捷键提示），散落的 text-[10px] 无法统一调行高。收编成两档。 */
      fontSize: {
        "3xs": ["0.625rem", { lineHeight: "0.875rem" }],
        "2xs": ["0.6875rem", { lineHeight: "1rem" }],
      },
      /* 动效 token（方案 §2.4）：织机的一切过渡都用 ease-weave——
         起步快、收尾缓，像梭子穿过经线后自然停住。时长四档，
         普通 hover 用 quick，面板进出用 weave。 */
      transitionTimingFunction: {
        weave: "cubic-bezier(0.22, 1, 0.36, 1)",
      },
      transitionDuration: {
        quick: "120ms",
        base: "180ms",
        slow: "280ms",
        weave: "420ms",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
        shimmer: {
          "0%": { backgroundPosition: "-200% 0" },
          "100%": { backgroundPosition: "200% 0" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        shimmer: "shimmer 2.5s linear infinite",
      },
    },
  },
  plugins: [
    /* 把 token 表写进 CSS 变量：`:root` 一套浅色（含工件的 --loom-* 默认值）、
       `.dark` 一套深色。之所以用 addBase 而不是写在 globals.css 里：
       变量值与 Tailwind 配色表（品牌色、阴影墨水色）必须同源，
       写在两处就一定会慢慢漂移。 */
    plugin(({ addBase }) => {
      addBase(baseCssVars());
    }),
    require("tailwindcss-animate"),
  ],
};

export default config;
