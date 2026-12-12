import { readFileSync } from "node:fs";

import { check } from "./_harness";

/**
 * D8 快捷键帮助与无障碍（docs/03-文档系统与协作/文档功能体验与扩展方案.md）。
 *
 * 新增 surface（大纲 tab、查找条、代码块偏好、快捷键面板）都要有可访问名，
 * 并且 `?` 不能抢输入框里的问号。
 */

const dialog = readFileSync("src/components/docs/DocShortcutsDialog.tsx", "utf8");
check("快捷键面板有标题与说明（Radix Dialog 的可访问名）", dialog.includes("<DialogTitle") && dialog.includes("<DialogDescription"));
check("帮助只列真实快捷键（含查找）", dialog.includes("打开富文本查找 / 替换"));
check("帮助说明 Esc 关闭与焦点归还", dialog.includes("焦点会回到打开它的位置"));

const editor = readFileSync("src/components/docs/DocEditor.tsx", "utf8");
check("`?`（Shift+/）打开帮助", editor.includes('event.key === "?"') && editor.includes('event.key === "/" && event.shiftKey'));
check("输入框/可编辑区不抢问号", editor.includes("el.isContentEditable") && editor.includes('"INPUT"'));
check("快捷键面板挂在文档页", editor.includes("<DocShortcutsDialog"));

const toolbar = readFileSync("src/components/docs/DocToolbar.tsx", "utf8");
check("工具条有可发现的快捷键入口", toolbar.includes('aria-label="键盘快捷键"'));

const rail = readFileSync("src/components/docs/DocRail.tsx", "utf8");
const railTabs = readFileSync("src/components/docs/DocRailTabs.tsx", "utf8");
check(
  "右栏只承载评论 / 信息两态（不再出现大纲 Tab），栏头统一分段键",
  rail.includes('aria-label="文档评论"') &&
    rail.includes("DocRailTabs") &&
    railTabs.includes('aria-label="右栏内容"') &&
    railTabs.includes("评论") &&
    railTabs.includes("信息") &&
    !railTabs.includes("大纲"),
);

const readerSidebar = readFileSync("src/components/knowledge/ReaderSidebar.tsx", "utf8");
check(
  "阅读左栏三视图有 ARIA tablist 关系",
  readerSidebar.includes('role="tablist"') && readerSidebar.includes("aria-selected"),
);

const codeBlock = readFileSync("src/components/render/CodeBlock.tsx", "utf8");
check("代码块有可访问分组名", codeBlock.includes('role="group"') && codeBlock.includes("代码块"));
