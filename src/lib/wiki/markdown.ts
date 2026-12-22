import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

/**
 * HTML → Markdown 的唯一实现（剪藏与邮件共用）。
 *
 * 从 `wiki/clip.ts` 抽出来放在纯模块里：邮件解析是离线纯函数，
 * 不该为了一个转换器把 prisma / dns 拖进单测。
 *
 * 规则边界（2026-12-22 按真实样本补齐）：
 *   - 显式移除 script / style / noscript / template：Turndown 默认会把它们的文本
 *     当正文输出（`contentFormat: "html"` 直投与邮件 HTML 都可能带）；
 *   - 图片后紧跟图注（`<p><span class="blog-figure"><img><span>caption</span></span></p>`
 *     这类同段结构）时，在图片后补段落分隔，避免 `![alt](url)caption` 粘连；
 *     标准 `<figure><figcaption>` 默认本来就有换段，重复规则保持结果一致；
 *   - 代码块语言除默认的 `code.language-*` 外，兼容 class 挂在 `<pre>` 上或
 *     `lang-*` 形态；无语言标记时输出与 Turndown 默认完全一致。
 */
export function htmlToMarkdown(html: string): string {
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
  });
  td.use(gfm);
  td.remove(["script", "style", "noscript", "template"]);

  td.addRule("imageCaptionBreak", {
    filter: (node) => node.nodeName === "IMG" && shouldBreakAfterImage(node),
    replacement: (_content, node) => {
      const image = imageMarkdown(td, node);
      return image ? `${image}\n\n` : "";
    },
  });

  td.addRule("codeBlockLanguage", {
    filter: (node) =>
      node.nodeName === "PRE" &&
      Boolean(node.firstChild) &&
      node.firstChild?.nodeName === "CODE",
    replacement: (_content, node, options) => {
      const codeEl = node.firstChild as HTMLElement;
      const code = codeEl.textContent ?? "";
      const language = codeBlockLanguage(node, codeEl);
      const fenceChar = (options.fence ?? "```").charAt(0);
      let fenceSize = 3;
      const fenceInCode = new RegExp(`^${fenceChar}{3,}`, "gm");
      let match: RegExpExecArray | null;
      while ((match = fenceInCode.exec(code))) {
        if (match[0].length >= fenceSize) fenceSize = match[0].length + 1;
      }
      const fence = fenceChar.repeat(fenceSize);
      return `\n\n${fence}${language}\n${code.replace(/\n$/, "")}\n${fence}\n\n`;
    },
  });

  return td.turndown(html).replace(/\n{3,}/g, "\n\n").trim();
}

function cleanAttribute(value: string | null): string {
  return value ? value.replace(/(\n+\s*)+/g, "\n") : "";
}

/** 与 Turndown 默认 image 规则同口径（只在这一条文本后需要补段落分隔时使用）。 */
function imageMarkdown(td: TurndownService, node: HTMLElement): string {
  const alt = td.escape(cleanAttribute(node.getAttribute("alt")));
  const rawSrc = node.getAttribute("src") ?? "";
  const escapedSrc = rawSrc.replace(/([<>()])/g, "\\$1");
  const src = escapedSrc.includes(" ") ? `<${escapedSrc}>` : escapedSrc;
  const title = cleanAttribute(node.getAttribute("title"));
  const titlePart = title ? ` "${title.replace(/"/g, '\\"')}"` : "";
  return src ? `![${alt}](${src}${titlePart})` : "";
}

function isWhitespaceText(node: Node): boolean {
  return node.nodeType === 3 && !(node.textContent ?? "").trim();
}

function isInsideLink(node: HTMLElement): boolean {
  for (let cur: Node | null = node; cur; cur = cur.parentNode) {
    if (cur.nodeType === 1 && (cur as HTMLElement).nodeName === "A") return true;
  }
  return false;
}

/**
 * 判定「图片后紧跟图注」：图片是所在容器的第一段内容，后面紧邻有文字的兄弟节点
 * （`<p><img>caption</p>`、`<figure><img><figcaption>`、`<span class=figure>…`），
 * 且不在链接里（避免把 `a > img + brand` 的 logo 拆开）。
 */
function shouldBreakAfterImage(node: HTMLElement): boolean {
  if (!node.parentNode || isInsideLink(node)) return false;
  let prev = node.previousSibling;
  while (prev && (isWhitespaceText(prev) || prev.nodeType === 8)) prev = prev.previousSibling;
  if (prev) return false;
  let next = node.nextSibling;
  while (next) {
    if (next.nodeType === 3) {
      if ((next.textContent ?? "").trim()) return true;
      next = next.nextSibling;
      continue;
    }
    if (next.nodeType === 1) {
      const tag = (next as HTMLElement).nodeName;
      if (tag === "IMG" || tag === "BR") {
        next = next.nextSibling;
        continue;
      }
      return Boolean((next.textContent ?? "").trim());
    }
    next = next.nextSibling;
  }
  return false;
}

/** 代码块语言：`language-*` / `lang-*`，class 可在 `<pre>` 或 `<code>` 上。 */
function codeBlockLanguage(pre: HTMLElement, code: HTMLElement): string {
  const classes = `${pre.getAttribute("class") ?? ""} ${code.getAttribute("class") ?? ""}`;
  const match = /\b(?:language|lang)-([a-zA-Z0-9_+-]+)/.exec(classes);
  return match?.[1] ?? "";
}
