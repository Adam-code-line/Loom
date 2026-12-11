import { readFileSync } from "node:fs";

import { findMatchesInSegments, findRanges, mapTextRange } from "@/lib/documents/find-text";

import { check } from "./_harness";

/**
 * D2 富文本查找替换（docs/03-文档系统与协作/文档功能体验与扩展方案.md）。
 *
 * 纯函数层锁"文本下标 → 文档位置"的换算；UI/快捷键/撤销栈用源码契约锁。
 */

const text = "Hello world, hello Loom. HELLO";

check("默认大小写不敏感", findRanges(text, "hello").length === 3);
check("可切换区分大小写", findRanges(text, "hello", true).length === 1);
check("命中下标覆盖完整词", (() => {
  const [first] = findRanges(text, "world");
  return first.start === 6 && first.end === 11;
})());
check("正则特殊字符被转义", findRanges("a.b axb", "a.b").length === 1);
check("空 query 不返回命中", findRanges(text, "").length === 0);
check("非重叠匹配", findRanges("aaaa", "aa").length === 2);

/* 跨文本节点：`Hello **world**` → 两个 text 节点。 */
const segments = [
  { start: 0, end: 6, pmStart: 1 }, // "Hello "
  { start: 6, end: 11, pmStart: 13 }, // "world"（中间隔着 strong 标记）
];
check("跨样式短语能命中并映射到两端", (() => {
  const matches = findMatchesInSegments("Hello world", segments, "Hello world");
  return matches.length === 1 && matches[0].from === 1 && matches[0].to === 18;
})());
check("命中完全落在第二个节点", (() => {
  const mapped = mapTextRange(segments, { start: 6, end: 11 });
  return mapped?.from === 13 && mapped?.to === 18;
})());

const findBar = readFileSync("src/components/docs/DocFindBar.tsx", "utf8");
check("查找条有 n/m 计数与 aria-live", findBar.includes("aria-live") && findBar.includes("activeIndex + 1"));
check("查找条有替换/全部替换", findBar.includes("替换") && findBar.includes("全部替换"));

const controller = readFileSync("src/components/docs/useBnFind.ts", "utf8");
check("Cmd/Ctrl+F 打开查找", controller.includes('event.key.toLowerCase() === "f"'));
check("Esc 关闭并把焦点还给正文", controller.includes("closeBar") && controller.includes("?.focus()"));
check("全部替换从后往前应用（位置不失效）", controller.includes("for (let index = matches.length - 1; index >= 0; index -= 1)"));
check("替换走编辑器事务（进撤销栈）", controller.includes("view.state.tr.insertText(replace"));

const plugin = readFileSync("src/components/docs/bn-find.ts", "utf8");
check("命中高亮用 ProseMirror 装饰器", plugin.includes("Decoration.inline") && plugin.includes("DecorationSet.create"));
check("按文本块拼接 inline 文本（跨样式可搜）", plugin.includes("child.isText") && plugin.includes("findMatchesInSegments"));

const css = readFileSync("src/app/globals.css", "utf8");
check("命中高亮用 tokens 颜色（无字面量）", css.includes(".doc-find-hit") && css.includes("hsl(var(--brand)"));

const bnEditor = readFileSync("src/components/docs/BlockNoteDocEditor.tsx", "utf8");
check("编辑面挂载查找条与控制器", bnEditor.includes("<DocFindBar") && bnEditor.includes("useBnFind(editor)"));

const sourceEditor = readFileSync("src/components/docs/MarkdownSourceEditor.tsx", "utf8");
check("源码模式复用 CodeMirror 自带搜索（basicSetup）", sourceEditor.includes("basicSetup"));
check("源码搜索面板中文化（Find → 查找）", sourceEditor.includes("SEARCH_PHRASES") && sourceEditor.includes('Find: "查找"'));
check("源码搜索面板固定在顶部", sourceEditor.includes("search({ top: true })"));
check("源码搜索面板使用站点 tokens 样式", css.includes(".loom-source-editor .cm-search"));
