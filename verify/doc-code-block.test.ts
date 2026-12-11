import { readFileSync } from "node:fs";

import {
  DEFAULT_CODE_BLOCK_PREFS,
  getCodeBlockPrefs,
  setCodeBlockPrefs,
} from "@/lib/code-block-prefs";
import { normalizeMarkdownCodeFences } from "@/lib/code-highlight";

import { check } from "./_harness";

/**
 * D4 代码块行号与换行开关（docs/03-文档系统与协作/文档功能体验与扩展方案.md）。
 *
 * 关键约束：行号/换行**不改变文档**——行号在只读面是 CSS counter、编辑面是
 * ProseMirror widget；换行只是 CSS（`html[data-code-wrap]`）。
 */

check(
  "默认：行号开、换行关",
  DEFAULT_CODE_BLOCK_PREFS.lineNumbers === true && DEFAULT_CODE_BLOCK_PREFS.wrap === false,
);
check("读取默认偏好一致", (() => {
  const prefs = getCodeBlockPrefs();
  return prefs.lineNumbers === true && prefs.wrap === false;
})());
setCodeBlockPrefs({ wrap: true, lineNumbers: false });
check("偏好可写回（同一会话立即生效）", (() => {
  const prefs = getCodeBlockPrefs();
  return prefs.wrap === true && prefs.lineNumbers === false;
})());
// 复位，避免影响同进程里的其它用例。
setCodeBlockPrefs({ wrap: false, lineNumbers: true });

const codeBlock = readFileSync("src/components/render/CodeBlock.tsx", "utf8");
check("只读代码块按行渲染（CSS counter 的载体）", codeBlock.includes('className="code-line"'));
check("标题栏有自动换行开关（对话流也可用）", codeBlock.includes("setCodeBlockPrefs({ wrap: !prefs.wrap })"));
check("行号开关只改 class，不拼进代码文本", !codeBlock.includes('prefix + " " + line'));

const bnLines = readFileSync("src/components/docs/bn-code-lines.ts", "utf8");
check("编辑面行号用 ProseMirror widget（非文档内容）", bnLines.includes("Decoration.widget"));
check("只处理 codeBlock 且按 \\n 计算逻辑行", bnLines.includes('node.type.name !== "codeBlock"') && bnLines.includes('text[index] === "\\n"'));
check("行号不进入选区/复制", bnLines.includes('setAttribute("aria-hidden", "true")'));

const css = readFileSync("src/app/globals.css", "utf8");
check("只读行号用 counter 且不可选中", css.includes("counter-increment: code-line") && css.includes("user-select: none"));
check("编辑面行号 widget 有样式", css.includes(".code-line-no"));
check("换行由根属性驱动（三面统一）", css.includes('html[data-code-wrap="on"]') && css.includes("white-space: pre-wrap"));
check("行号开关由根属性驱动", css.includes('html[data-code-line-numbers="off"]'));

const toolbar = readFileSync("src/components/docs/DocToolbar.tsx", "utf8");
check("工具条提供代码块显示菜单（只读也可用）", toolbar.includes("<CodeBlockPrefsMenu />"));

/* ── 围栏语言归一化：坏 info 不能让整页编辑器崩（BlockNote 对未知语言 throw） ── */

check("围栏脏 info（`\\`）降级 text", (() => {
  return normalizeMarkdownCodeFences("```\\\ncode\n```") === "```text\ncode\n```";
})());

check("围栏未知语言（prisma）降级 text，代码内容不动", (() => {
  const output = normalizeMarkdownCodeFences("```prisma\nmodel A {}\n```");
  return output === "```text\nmodel A {}\n```";
})());

check("认识的别名原样保留（js/ts/bash 不改写存储口径）", (() => {
  return (
    normalizeMarkdownCodeFences("```ts\nconst a = 1;\n```") === "```ts\nconst a = 1;\n```" &&
    normalizeMarkdownCodeFences("```bash\necho hi\n```") === "```bash\necho hi\n```" &&
    normalizeMarkdownCodeFences("```js\nconst a = 1;\n```") === "```js\nconst a = 1;\n```"
  );
})());

check("合法围栏与代码正文原样保留（含围栏内以 ``` 开头的代码行）", (() => {
  const input = "```python\nprint('x')\n```\n\n```text\n```not-a-fence\n```";
  return normalizeMarkdownCodeFences(input) === input;
})());

check("contentToBnBlocks 在解析前调用围栏归一化（唯一入口防线）", (() => {
  const src = readFileSync("src/lib/documents/blocknote-serialize.ts", "utf8");
  return src.includes("normalizeMarkdownCodeFences(segment.text");
})());
