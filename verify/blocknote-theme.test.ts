// BlockNote 编辑面视觉对齐的守卫测试（编辑器升级方案 P2 视觉对齐 A+B 档）。
//
// 为什么必须有这一层：globals.css 的 `.blocknote-doc` 覆盖段全部依赖 BN 0.57 的
// 内部选择器（[data-content-type]/[data-level]/.bn-* 类）。BN 升级时这些选择器
// 可能整体改名，样式覆盖会**静默失效**（编辑面退回 BN 默认大标题丑样式）——
// CSS 无法在构建期报错，这里做两道闸：
//   1. 关键选择器存在：升级后跑测试立刻知道哪条覆盖失去目标；
//   2. 无颜色字面量：覆盖段颜色只许走 tokens 变量（AGENTS 硬规矩，暗色不穿帮）。
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { check } from "./_harness";

const css = readFileSync(join(import.meta.dirname, "../src/app/globals.css"), "utf8");

// ---- 1. 关键选择器存在（BN 0.57 内部实现的锚点清单）----
const ANCHORS = [
  // 排版阶梯：--level 变量 + 六级 data-level
  '[data-content-type="heading"]',
  '[data-content-type="heading"][data-level="6"]',
  "--level: 1.5rem",
  // 正文基线：BN 写死 Inter/16px 的默认类
  ".bn-default-styles",
  // 双标题降级（首块 h1 → 20px）
  ".bn-block-group",
  // 引用/分割线（BN 硬编码灰的替换）
  '[data-content-type="quote"] blockquote',
  '[data-content-type="divider"] hr',
  // BN 原生表格（遮盖溢出修复：换行 + 紧凑字号）——必须锚死在原生表块上，
  // 否则会穿透进 Loom 块的 React 表格（实测故障：fixed + nowrap 叠盖）。
  '[data-content-type="table"] table',
  '[data-content-type="table"] td',
  // Loom 块编辑面适配：解除 nowrap + auto 布局
  '[data-content-type="loomBlock"] table',
  '[data-content-type="loomBlock"] td',
  "white-space: normal",
  "overflow-wrap: anywhere",
  // 浮层（Mantine 变量观感的替换）
  ".bn-mantine .bn-toolbar",
  ".bn-mantine .bn-suggestion-menu",
  // 硬编码色修正
  ".selectedCell::after",
  ".bn-preview-placeholder",
  ".ProseMirror-selectednode",
  // 正文链接：BN 的 :where() 重置被 preflight 压掉，必须由项目显式补回下划线
  ".blocknote-doc .bn-editor a",
];
for (const anchor of ANCHORS) {
  check(`globals.css 覆盖段含锚点 ${anchor}`, css.includes(anchor));
}

// ---- 2. 覆盖段无颜色字面量（只查声明，注释里的说明色值不拦）----
const start = css.indexOf("BlockNote 编辑面主题映射");
const section = css.slice(start, css.indexOf("@media", start));
// 剥掉全部 /* … */ 块注释（注释里的"BN 默认硬编码灰 #7d797a"是说明文字，
// 只检查真正的声明行）。
const withoutComments = section.replace(/\/\*[\s\S]*?\*\//g, "");
const hex = /#[0-9a-fA-F]{3,8}\b/.exec(withoutComments);
check("BlockNote 覆盖段声明无 hex 字面量", hex === null, hex?.[0] ?? "");
const rgbLiteral = /rgba?\(/.exec(withoutComments);
check("BlockNote 覆盖段声明无 rgb() 字面量", rgbLiteral === null, rgbLiteral?.[0] ?? "");
check("BlockNote 覆盖段颜色走 tokens（hsl(var(--…）", withoutComments.includes("hsl(var(--"));
check(
  "正文链接有实线下划线 + hover 主题色（与纯文本区分）",
  /\.blocknote-doc \.bn-editor a\s*\{[^}]*text-decoration:\s*underline/.test(withoutComments) &&
    /\.blocknote-doc \.bn-editor a:hover\s*\{[^}]*color:\s*hsl\(var\(--primary\)\)/.test(
      withoutComments,
    ),
);

// ---- 3. 表格作用域不许写宽（这次故障的守坑断言）----
// ".ProseMirror table" 这种宽选择器会命中 Loom 块内的 React 表格，把
// TableBlock 的 whitespace-nowrap 撞成 fixed 等宽 → 文本溢出叠盖。
const wideTable = /\.blocknote-doc[^{]*\.ProseMirror\s+table\s*\{/.test(withoutComments);
check("BN 表格规则不以宽选择器 .ProseMirror table 书写", !wideTable);
check(
  "Loom 块根容器带 min-w-0（flex 收缩）",
  // B2 解耦后 Loom 块渲染迁到 blocknote-schema.tsx。
  readFileSync(
    join(import.meta.dirname, "../src/components/docs/blocknote-schema.tsx"),
    "utf8",
  ).includes("group/loomblock relative w-full min-w-0"),
);
