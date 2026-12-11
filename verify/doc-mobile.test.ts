import { existsSync, readFileSync } from "node:fs";

import { check } from "./_harness";

/**
 * D5 移动端格式条（docs/03-文档系统与协作/文档功能体验与扩展方案.md）。
 *
 * 结论：BlockNote 0.57 自带 MobileFormattingToolbarController（粗体/斜体/
 * 链接/代码），不重复实现；项目层只补安全区与超窄屏兜底。这个测试锁住
 * "没有第二套命令"以及"安全区规则还在"。
 */

const css = readFileSync("src/app/globals.css", "utf8");
check("移动端格式条参与视口宽度（--bn-vv-width）", css.includes(".bn-mobile-formatting-toolbar") && css.includes("--bn-vv-width"));
check("适配刘海安全区", css.includes("env(safe-area-inset-bottom"));
check("超窄屏横向兜底（不裁掉按钮）", css.includes("overscroll-behavior-x: contain"));

const bnEditor = readFileSync("src/components/docs/BlockNoteDocEditor.tsx", "utf8");
check("未关闭 BlockNote 默认格式工具条", !bnEditor.includes("formattingToolbar={false}"));
check("没有引入第二套移动端格式命令组件", !existsSync("src/components/docs/MobileFormatBar.tsx"));

check(
  "上游确实提供 mobile 格式条（升级依赖时若被移除，这里会先失败）",
  existsSync("node_modules/@blocknote/react/dist/blocknote-react.js") &&
    readFileSync("node_modules/@blocknote/react/dist/blocknote-react.js", "utf8").includes("bn-mobile-formatting-toolbar"),
);
