"use client";

import { Check, Copy, Download, WrapText } from "lucide-react";
import {
  Children,
  isValidElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

// 只取类型：运行时用动态 import 拉高亮器——shiki 内核不能进共享首屏
// （CodeBlock 在对话、只读文档、历史预览都会被静态引用）。
import type { HighlightToken } from "@/lib/code-highlight";
import { setCodeBlockPrefs, useCodeBlockPrefs } from "@/lib/code-block-prefs";

/**
 * 对话流里的代码块（Markdown 的 ``` 围栏）。
 *
 * Gemini / ChatGPT 那类产品的代码块有两个"理所当然"的能力，之前这里都没有：
 *
 *   - **一键复制**：模型给的代码第一件事就是被拿去用，让用户自己拖选等于没做；
 *   - **下载**：长一点的代码（一整个文件、一份配置）用户要的是文件，不是剪贴板。
 *
 * 另外补了语言标签：以前围栏里的 `language-ts` 只变成一个没人看见的 className，
 * 代码块因此"不像代码块"——现在它有了标题栏，形状才对得上用户对代码块的预期。
 *
 * 两个实现细节：
 *   - 复制内容从**子元素递归提取**，而不是读 `node.position`：流式期间 react-markdown
 *     每次重渲染的节点都是新的，按 offset 切原文在围栏未闭合时会切错；递归取文本最稳。
 *   - 复制结果给**即时反馈**（图标换成对勾 + 文案），2 秒后回来。
 *     剪贴板 API 在非 HTTPS / 无权限时会抛错，这里吞掉并保留原状，绝不让按钮变成"点了没反应"。
 */

/** 语言 → 文件后缀。下载的文件名要用，认不出的语言退回 txt。 */
const EXTENSIONS: Record<string, string> = {
  javascript: "js",
  js: "js",
  jsx: "jsx",
  typescript: "ts",
  ts: "ts",
  tsx: "tsx",
  python: "py",
  py: "py",
  bash: "sh",
  sh: "sh",
  shell: "sh",
  zsh: "sh",
  json: "json",
  html: "html",
  css: "css",
  scss: "scss",
  sql: "sql",
  yaml: "yml",
  yml: "yml",
  toml: "toml",
  markdown: "md",
  md: "md",
  go: "go",
  rust: "rs",
  rs: "rs",
  java: "java",
  kotlin: "kt",
  swift: "swift",
  c: "c",
  cpp: "cpp",
  "c++": "cpp",
  csharp: "cs",
  php: "php",
  ruby: "rb",
  xml: "xml",
  dockerfile: "Dockerfile",
};

/** 语言标签要显示得好看一点（模型写的常常是 `ts` / `py` 这类缩写）。 */
const LABELS: Record<string, string> = {
  js: "JavaScript",
  ts: "TypeScript",
  tsx: "TSX",
  jsx: "JSX",
  py: "Python",
  sh: "Shell",
  yml: "YAML",
  md: "Markdown",
  rs: "Rust",
  rb: "Ruby",
  kt: "Kotlin",
  cs: "C#",
  php: "PHP",
};

/**
 * 把 React 子元素递归摊平成纯文本（代码块里只有字符串，没有嵌套组件）。
 * 复制与下载都用它取原文——**唯一一处**决定"用户拿走的代码是什么"。
 */
export function codeText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") {
    return "";
  }
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(codeText).join("");
  if (isValidElement(node)) {
    return codeText((node.props as { children?: ReactNode }).children);
  }
  return "";
}

export function CodeBlock({
  children,
  language,
}: {
  children?: ReactNode;
  /** 围栏的 info string（`language-ts` 里的 ts）；没有标注语言时为 undefined。 */
  language?: string;
}) {
  const code = codeText(children);
  const prefs = useCodeBlockPrefs();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * 语法高亮（与编辑面 / 只读文档同一套 token 主题）。
   * 语言包首次出现时才异步加载；加载/高亮完成前先显示纯文本，
   * 流式输出时每次内容变化都重新高亮（旧结果取消，不会闪回）。
   */
  const [highlightLines, setHighlightLines] = useState<HighlightToken[][] | null>(null);
  useEffect(() => {
    let cancelled = false;
    setHighlightLines(null);
    void import("@/lib/code-highlight")
      .then(({ highlightCodeToLines }) => highlightCodeToLines(code, language))
      .then((lines) => {
        if (!cancelled) setHighlightLines(lines);
      })
      .catch(() => {
        // 高亮器 chunk 加载失败：保持纯文本，代码块本身不受影响。
      });
    return () => {
      cancelled = true;
    };
  }, [code, language]);

  // 卸载 / 重渲染时清掉定时器，避免对已卸载组件 setState。
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      // 非安全上下文（http）或用户拒权时会走到这里。
      // 不做 alert / 不静默失败：把按钮留在原状，用户还能手动选中复制。
    }
  }, [code]);

  const download = useCallback(() => {
    const ext = EXTENSIONS[language ?? ""] ?? "txt";
    const blob = new Blob([code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `code.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }, [code, language]);

  const label = language
    ? (LABELS[language] ?? language.toUpperCase())
    : "CODE";

  /**
   * 每一行一个块级 span：行号用 CSS counter 生成（不进入复制文本，也不改
   * markdown）。高亮未就绪时按纯文本切行，视觉上不会先出现"没有行号"的
   * 中间态再跳一下。
   */
  const lineNodes: ReactNode[] = highlightLines
    ? highlightLines.map((line) =>
        line.map((token, tokenIndex) => (
          <span
            key={tokenIndex}
            style={{
              color: token.color,
              fontStyle: token.italic ? "italic" : undefined,
              fontWeight: token.bold ? 600 : undefined,
            }}
          >
            {token.content}
          </span>
        )),
      )
    : code.split("\n").map((line) => line);

  return (
    <figure
      role="group"
      aria-label={`${label} 代码块`}
      className="group my-4 overflow-hidden rounded-xl border border-[hsl(var(--code-surface-border))] bg-[hsl(var(--code-surface))]"
    >
      <figcaption className="flex items-center justify-between gap-2 border-b border-[hsl(var(--code-surface-border))] px-3 py-1.5">
        <span className="font-mono text-2xs uppercase tracking-wider text-[hsl(var(--code-muted))]">
          {label}
        </span>
        <div className="flex items-center gap-0.5">
          <CodeAction
            onClick={() => setCodeBlockPrefs({ wrap: !prefs.wrap })}
            label={prefs.wrap ? "取消自动换行" : "自动换行"}
            done={prefs.wrap}
          >
            <WrapText size={13} />
          </CodeAction>
          <CodeAction
            onClick={copy}
            label={copied ? "已复制" : "复制代码"}
            done={copied}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </CodeAction>
          <CodeAction onClick={download} label="下载文件">
            <Download size={13} />
          </CodeAction>
        </div>
      </figcaption>
      <pre
        className={`code-pre overflow-x-auto py-4 text-[0.8125rem] leading-[1.65] text-[hsl(var(--code-text))] ${
          prefs.lineNumbers ? "pl-12 pr-5" : "px-5"
        }`}
      >
        <code className="code-lines font-mono">
          {lineNodes.map((content, lineIndex) => (
            <span key={lineIndex} className="code-line">
              {content}
            </span>
          ))}
        </code>
      </pre>
    </figure>
  );
}

/**
 * 标题栏上的小按钮。
 *
 * 刻意做成"图标 + 隐藏文字"：`title` 与 `aria-label` 保证可访问性与悬停提示，
 * 视觉上只留图标（代码块本来就窄，两个带文字的按钮会把标题栏挤满）。
 */
function CodeAction({
  onClick,
  label,
  done,
  children,
}: {
  onClick: () => void;
  label: string;
  done?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-2xs transition-colors hover:bg-[hsl(var(--code-surface-border)/0.45)] ${
        done ? "text-brand" : "text-[hsl(var(--code-muted))] hover:text-[hsl(var(--code-text))]"
      }`}
    >
      {children}
      <span className={done ? "inline" : "hidden sm:inline"}>{label}</span>
    </button>
  );
}

/**
 * 从 react-markdown 传给 `pre` 的子元素里读出语言。
 *
 * `language-ts` 挂在里层 `code` 元素的 className 上，`pre` 自身没有，
 * 所以要往子元素上看一层。
 */
export function codeLanguage(children: ReactNode): string | undefined {
  const [first] = Children.toArray(children);
  if (!isValidElement(first)) return undefined;
  const className = (first.props as { className?: string }).className ?? "";
  return /language-([\w+#-]+)/.exec(className)?.[1];
}
