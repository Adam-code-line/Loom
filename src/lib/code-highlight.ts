import { createBundledHighlighter } from "@shikijs/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";

/**
 * 全站唯一的高亮器（编辑面 / 只读面 / 对话流共用）。
 *
 * 为什么不用 `@blocknote/code-block` 自带的 `syntaxHighlighter`：
 * 它内置 github 明暗两套主题，颜色是写死的十六进制；而我们所有代码面都是
 * 深色画布，颜色必须吃 `--code-syntax-*` tokens（方案 §14.2）。这里用同一
 * 套 shiki 内核 + 自定义主题，主题里每个颜色直接写 `hsl(var(--...)))`，
 * 切主题时高亮跟着走，三个渲染面永远一致。
 *
 * 体积：shiki 内核只进编辑态惰性 chunk（增量实测 +29KB gzip，≤80KB 预算）；
 * 每种语言的语法包由动态 import 按需加载，代码块出现该语言时才拉取。
 */

/** 语言白名单（与编辑器下拉、只读面共用；语言包按需加载）。 */
const LANG_LOADERS = {
  typescript: () => import("@shikijs/langs-precompiled/typescript"),
  tsx: () => import("@shikijs/langs-precompiled/tsx"),
  javascript: () => import("@shikijs/langs-precompiled/javascript"),
  jsx: () => import("@shikijs/langs-precompiled/jsx"),
  json: () => import("@shikijs/langs-precompiled/json"),
  shellscript: () => import("@shikijs/langs-precompiled/shellscript"),
  css: () => import("@shikijs/langs-precompiled/css"),
  html: () => import("@shikijs/langs-precompiled/html"),
  python: () => import("@shikijs/langs-precompiled/python"),
  sql: () => import("@shikijs/langs-precompiled/sql"),
  markdown: () => import("@shikijs/langs-precompiled/markdown"),
  yaml: () => import("@shikijs/langs-precompiled/yaml"),
};

/** 常见缩写 / 别名 → 白名单语言 id。 */
const LANG_ALIASES: Record<string, string> = {
  ts: "typescript",
  js: "javascript",
  sh: "shellscript",
  bash: "shellscript",
  shell: "shellscript",
  zsh: "shellscript",
  console: "shellscript",
  md: "markdown",
  yml: "yaml",
  py: "python",
  "c#": "csharp",
  rs: "rust",
};

/**
 * 高亮主题：颜色全部是 CSS 变量，不写死色值。
 * 代码画布固定深色（`--code-surface`），所以只注册一套 dark 主题。
 */
const THEME = {
  name: "loom-dark",
  type: "dark" as const,
  colors: {
    "editor.background": "transparent",
    "editor.foreground": "hsl(var(--code-text))",
  },
  settings: [
    {
      scope: ["comment", "punctuation.definition.comment"],
      settings: { foreground: "hsl(var(--code-syntax-comment))", fontStyle: "italic" },
    },
    {
      scope: ["keyword", "storage", "storage.type", "keyword.control", "keyword.operator.new"],
      settings: { foreground: "hsl(var(--code-syntax-keyword))" },
    },
    {
      scope: ["string", "string.quoted", "string.template", "punctuation.definition.string"],
      settings: { foreground: "hsl(var(--code-syntax-string))" },
    },
    {
      scope: ["constant.numeric", "constant.language", "constant.character", "constant.other"],
      settings: { foreground: "hsl(var(--code-syntax-number))" },
    },
    {
      scope: ["entity.name.function", "support.function", "meta.function-call", "variable.function"],
      settings: { foreground: "hsl(var(--code-syntax-function))" },
    },
    {
      scope: [
        "entity.name.type",
        "entity.name.class",
        "support.type",
        "support.class",
        "variable.other.class",
      ],
      settings: { foreground: "hsl(var(--code-syntax-type))" },
    },
    {
      scope: ["variable", "variable.other", "variable.parameter", "meta.object-literal.key"],
      settings: { foreground: "hsl(var(--code-syntax-variable))" },
    },
    {
      scope: ["punctuation", "meta.brace", "keyword.operator"],
      settings: { foreground: "hsl(var(--code-syntax-punct))" },
    },
    {
      scope: ["entity.name.tag", "support.type.property-name", "meta.tag"],
      settings: { foreground: "hsl(var(--code-syntax-tag))" },
    },
    {
      scope: ["markup.heading", "markup.bold", "entity.name.section"],
      settings: { foreground: "hsl(var(--code-syntax-keyword))", fontStyle: "bold" },
    },
    {
      scope: ["markup.italic"],
      settings: { fontStyle: "italic" },
    },
    {
      scope: ["invalid", "invalid.illegal"],
      settings: { foreground: "hsl(var(--code-syntax-invalid))" },
    },
  ],
};

const createHighlighter = createBundledHighlighter({
  langs: LANG_LOADERS,
  themes: { "loom-dark": THEME },
  engine: () => createJavaScriptRegexEngine(),
});

let highlighterPromise: ReturnType<typeof createHighlighter> | null = null;

/** 单例高亮器（编辑面插件与只读面共用；首次调用才加载内核）。 */
export function getHighlighter(): ReturnType<typeof createHighlighter> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({ themes: ["loom-dark"], langs: [] });
  }
  return highlighterPromise;
}

/** 归一化围栏语言；不认识 / 纯文本返回 null（不渲染高亮）。 */
export function normalizeCodeLanguage(raw?: string): string | null {
  const key = (raw ?? "").trim().toLowerCase();
  if (!key) return null;
  if (["text", "txt", "plain", "plaintext", "none"].includes(key)) return null;
  const lang = LANG_ALIASES[key] ?? key;
  return lang in LANG_LOADERS ? lang : null;
}

/**
 * 解析 markdown 前归一化围栏语言（编辑器防线）。
 *
 * BlockNote 的 code block 对未知语言**直接 throw**：
 * `Language ${n} is not supported.` —— 一份文档里出现 ```\、```prisma、
 * ```c 这种信息串，整页编辑器就会崩。这里的策略是**只修认识不了的**：
 *   - 认识的语言 / 别名（js、ts、bash…）原文保留：BlockNote 能解析，而且
 *     改写会污染"未编辑透传"的逐字节口径；
 *   - 未知 / 脏 info 一律降级 ```text（代码内容一字不动，只是不高亮）。
 * 围栏内的代码行不受影响（闭合围栏不能带 info，带 info 的 ``` 行按内容保留）。
 */
export function normalizeMarkdownCodeFences(markdown: string): string {
  if (!markdown.includes("```")) return markdown;
  const lines = markdown.split("\n");
  let inside = false;
  let fenceLength = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const match = /^([ \t]{0,3})(`{3,})(.*)$/.exec(line);
    if (!match) continue;
    const [, indent, fence, rest] = match;
    const info = rest.trim();

    if (!inside) {
      inside = true;
      fenceLength = fence.length;
      if (!info) continue;
      const token = (info.split(/\s+/)[0] ?? "").toLowerCase();
      const known =
        ["text", "txt", "plain", "plaintext", "none"].includes(token) ||
        normalizeCodeLanguage(token) !== null;
      // 未知语言降级 text；认识的保留原文（别名不迁移，避免无改动保存时重写文档）。
      lines[index] = `${indent}${fence}${known ? token : "text"}`;
      continue;
    }

    // 闭合围栏不允许带 info；长度不短于开启围栏才算闭合。
    if (info === "" && fence.length >= fenceLength) {
      inside = false;
      fenceLength = 0;
    }
  }
  return lines.join("\n");
}

export interface HighlightToken {
  content: string;
  color?: string;
  italic?: boolean;
  bold?: boolean;
}

/** 超过这个长度的代码不高亮：一屏以上的大文件，高亮 CPU 换不来可读性。 */
const MAX_HIGHLIGHT_CHARS = 20_000;

/**
 * 只读面 / 对话流的逐行 token（React 直接渲染 span，不走 innerHTML）。
 * 语言不认识、加载失败、代码过长时返回 null，调用方退回纯文本。
 */
export async function highlightCodeToLines(
  code: string,
  language?: string,
): Promise<HighlightToken[][] | null> {
  const lang = normalizeCodeLanguage(language);
  if (!lang || !code || code.length > MAX_HIGHLIGHT_CHARS) return null;
  try {
    const highlighter = await getHighlighter();
    if (!highlighter.getLoadedLanguages().includes(lang)) {
      await highlighter.loadLanguage(lang as never);
    }
    const { tokens } = highlighter.codeToTokens(code, {
      lang: lang as never,
      theme: "loom-dark",
    });
    return tokens.map((line) =>
      line.map((token) => ({
        content: token.content,
        color: token.color,
        italic: Boolean(token.fontStyle && token.fontStyle & 1),
        bold: Boolean(token.fontStyle && token.fontStyle & 2),
      })),
    );
  } catch {
    // 语言包加载失败 / 正则引擎异常：静默退回纯文本，不让代码块消失。
    return null;
  }
}
