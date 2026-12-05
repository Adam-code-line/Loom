/**
 * 代码块回归：AI 给的代码要"像个代码块"，并且拿得走。
 *
 * 断言的是三件事：
 *   1. Markdown 围栏渲染出的是 CodeBlock（有语言标签 / 复制 / 下载），不是光秃秃的 pre；
 *   2. 复制与下载用的文本 == 代码原文（递归提取，不能多出 / 少掉字符）；
 *   3. 语言识别正确（决定标题栏标签与下载后缀）。
 *
 * 跑法：npx vitest run verify/code-block.test.ts
 */
import { readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Markdown } from "../src/lib/chat/markdown";
import { codeLanguage, codeText } from "../src/components/render/CodeBlock";

import { check } from "./_harness";

const CODE = "const a = 1;\nconsole.log(a);";

// ── 1. 带语言的围栏 ────────────────────────────────────────────
const ts = renderToStaticMarkup(
  createElement(Markdown, { source: `\`\`\`ts\n${CODE}\n\`\`\`` }),
);
check("围栏渲染成 CodeBlock（不再是裸 pre）", ts.includes("<figure"));
check("标题栏显示语言标签", ts.includes("TypeScript"), ts.slice(0, 120));
check("有复制按钮", ts.includes("复制代码") && ts.includes("aria-label=\"复制代码\""));
check("有下载按钮", ts.includes("下载文件"));
check("代码内容原样渲染（含换行与缩进）", ts.includes("const a = 1;"));

// ── 2. 没标语言的围栏：标签退回 CODE，按钮仍在 ──────────────────
const plain = renderToStaticMarkup(
  createElement(Markdown, { source: `\`\`\`\n${CODE}\n\`\`\`` }),
);
check("无语言标注时标签为 CODE", plain.includes(">CODE<"));
check("无语言标注时按钮仍在", plain.includes("下载文件"));

// ── 3. 普通段落不该变成代码块 ───────────────────────────────────
const text = renderToStaticMarkup(
  createElement(Markdown, { source: "这是一段普通文字，不是代码。" }),
);
check("普通段落不渲染成代码块", !text.includes("<figure"));

// ── 4. 文本提取：复制的内容必须与原文逐字一致 ────────────────────
check(
  "codeText 能从嵌套子元素里取出纯文本",
  codeText([
    "const a = 1;\n",
    createElement("code", null, "console.log(a);"),
  ]) === CODE,
  JSON.stringify(codeText(["const a = 1;\n", createElement("code", null, "console.log(a);")])),
);
check("codeText 对空输入返回空串", codeText(null) === "" && codeText(42) === "42");

// ── 5. 语言识别 ────────────────────────────────────────────────
check(
  "codeLanguage 从 code 元素的 className 读语言",
  codeLanguage(createElement("code", { className: "language-ts" })) === "ts",
);
check(
  "codeLanguage 对 C++ 这类带符号的也认",
  codeLanguage(createElement("code", { className: "language-c++" })) === "c++",
);
check(
  "codeLanguage 认不出时返回 undefined（而不是报错）",
  codeLanguage(createElement("code", {})) === undefined &&
    codeLanguage("纯文本") === undefined,
);

// ── 6. 语法高亮：编辑 / 只读 / 对话三面同一套 token 主题 ──────────
const highlighterSrc = readFileSync("src/lib/code-highlight.ts", "utf8");
check(
  "高亮主题只引用 --code-syntax-* tokens（不写死色值）",
  highlighterSrc.includes("hsl(var(--code-syntax-") && !/#[0-9a-f]{3,6}\b/i.test(highlighterSrc),
);
check(
  "语言包按需动态加载（不把全部语法打进主 chunk）",
  highlighterSrc.includes("import(\"@shikijs/langs-precompiled/typescript\")"),
);
check(
  "对话/只读代码块接同一高亮器",
  readFileSync("src/components/render/CodeBlock.tsx", "utf8").includes("highlightCodeToLines"),
);
check(
  "编辑面接同一高亮器",
  readFileSync("src/components/docs/useBnSync.ts", "utf8").includes(
    "SyntaxHighlightingExtension({ createHighlighter: getHighlighter",
  ),
);
const tokenSrc = readFileSync("src/lib/theme/tokens.ts", "utf8");
check(
  "tokens 定义完整语法高亮变量",
  [
    "--code-syntax-comment",
    "--code-syntax-keyword",
    "--code-syntax-string",
    "--code-syntax-number",
    "--code-syntax-function",
    "--code-syntax-type",
    "--code-syntax-variable",
    "--code-syntax-punct",
    "--code-syntax-tag",
    "--code-syntax-invalid",
  ].every((token) => tokenSrc.includes(`"${token}"`)),
);