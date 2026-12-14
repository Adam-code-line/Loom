/**
 * 命令面板（P7，cmdk）接线回归。
 *
 * 纯结构断言（与 preferences.test.ts 同路数）：⌘K 这类"只在交互时
 * 才会露头"的功能，类型检查照不到断线——面板没挂、快捷键没绑、
 * 文档取数没接，构建都会过。这里把三处接线钉住：
 *
 *   1. cmdk 在依赖里（别在重构时被顺手删掉）；
 *   2. AppShell 挂了 CommandPalette、绑了 ⌘K/Ctrl+K、两个 Rail 实例
 *      都带鼠标入口；
 *   3. CommandPalette 取 /api/documents、导航清单与左轨同源目的地、
 *      选中后 router.push。
 */
import { readFileSync } from "node:fs";

import { check } from "./_harness";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const pkg = JSON.parse(read("package.json")) as {
  dependencies: Record<string, string>;
};
check("cmdk 在依赖里（命令面板的键盘导航原语）", typeof pkg.dependencies.cmdk === "string");

const shellSrc = read("src/components/layout/AppShell.tsx");
check(
  "AppShell 挂载 CommandPalette 并绑 ⌘K / Ctrl+K（带 preventDefault）",
  shellSrc.includes("<CommandPalette") &&
    shellSrc.includes("metaKey") &&
    shellSrc.includes("ctrlKey") &&
    shellSrc.includes('=== "k"') &&
    shellSrc.includes("preventDefault"),
);
check(
  "两个 Rail 实例都拿到 onOpenCommand（桌面轨 + 移动抽屉）",
  (shellSrc.match(/onOpenCommand=/g) ?? []).length === 2,
);

const railSrc = read("src/components/layout/Rail.tsx");
check(
  "Rail 底部有命令面板入口按钮",
  railSrc.includes("onOpenCommand") && railSrc.includes("打开命令面板"),
);

const paletteSrc = read("src/components/layout/CommandPalette.tsx");
check(
  "命令面板打开时拉一次 /api/documents（本地过滤，全文检索留在 /docs；含草稿显式传参 M6）",
  paletteSrc.includes('fetch("/api/documents?inbox=all")') && !paletteSrc.includes("q="),
);
check(
  "导航清单覆盖左轨目的地（今天/对话/知识库/全部文档/图谱/扩展/设置）+ 工作台全部任务 + 首页",
  ["/today", "/c/new", "/docs/wiki", "/docs/all", "/docs/graph", "/today?view=all", "/settings/extensions", "/settings", "/"].every(
    (p) => paletteSrc.includes(`"${p}"`),
  ),
);
check(
  "左轨不再并列任务台（B5：任务台并入工作台，/tasks 只做重定向）",
  !railSrc.includes('href: "/tasks"') && paletteSrc.includes('href: "/today?view=all"'),
);
check(
  "选中后跳转走 next/navigation（router.push）",
  paletteSrc.includes('from "next/navigation"') && paletteSrc.includes("router.push"),
);
check(
  "动作组含明暗三态循环（light → dark → system）",
  paletteSrc.includes("THEME_NEXT") &&
    paletteSrc.includes("system: \"light\"") &&
    paletteSrc.includes("setTheme"),
);
