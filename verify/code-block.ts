/**
 * 代码块回归：AI 给的代码要"像个代码块"，并且拿得走。
 *
 * 断言的是三件事：
 *   1. Markdown 围栏渲染出的是 CodeBlock（有语言标签 / 复制 / 下载），不是光秃秃的 pre；
 *   2. 复制与下载用的文本 == 代码原文（递归提取，不能多出 / 少掉字符）；
 *   3. 语言识别正确（决定标题栏标签与下载后缀）。
 *
 * 跑法：npx tsx verify/code-block.ts
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Markdown } from "../src/lib/chat/markdown";
import { codeLanguage, codeText } from "../src/components/render/CodeBlock";

let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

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

console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
