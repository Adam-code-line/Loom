/**
 * 把渲染后的 DOM 文本当成一条可寻址的字符串（选区评论与高亮共用）。
 *
 * 为什么需要它：评论锚点存的是"引文 + 归一化偏移"，落到只读面（react-markdown
 * 产出的 DOM）或编辑面（ProseMirror 产出的 contenteditable）都要回答
 * "这句话在 DOM 的哪两个文本节点之间"。浏览器没有跨节点的字符串索引，
 * 这里自己建一张 run 表（文本节点 → 拼接文本下标）。
 *
 * 跳过按钮 / 脚本 / SVG / aria-hidden：块右上角的复制按钮、代码块语言
 * 标签都是 UI chrome，不该参与引文匹配（否则同一句话可能匹配到按钮文案）。
 */

export interface TextRun {
  node: Text;
  /** 该文本节点在拼接文本里的起止下标（左闭右开）。 */
  start: number;
  end: number;
}

export interface TextIndex {
  text: string;
  runs: TextRun[];
}

const SKIP_SELECTOR =
  "button,script,style,svg,noscript,[aria-hidden='true'],[data-comment-skip]";

/** 收集一个块内"真正属于正文"的文本节点。 */
export function buildTextIndex(root: Node): TextIndex {
  const runs: TextRun[] = [];
  let text = "";
  if (typeof document === "undefined") return { text, runs };

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let node: Node | null = walker.nextNode();
  while (node) {
    const t = node as Text;
    if (t.data) {
      runs.push({ node: t, start: text.length, end: text.length + t.data.length });
      text += t.data;
    }
    node = walker.nextNode();
  }
  return { text, runs };
}

/** 拼接文本下标 → DOM Range（跨文本节点也能正确 setStart/setEnd）。 */
export function rangeFromOffsets(index: TextIndex, start: number, end: number): Range | null {
  if (typeof document === "undefined") return null;
  if (start < 0 || end <= start || end > index.text.length) return null;
  const startRun = index.runs.find((run) => start >= run.start && start < run.end);
  const endRun = index.runs.find((run) => end - 1 >= run.start && end - 1 < run.end);
  if (!startRun || !endRun) return null;

  const range = document.createRange();
  range.setStart(startRun.node, start - startRun.start);
  range.setEnd(endRun.node, end - 1 - endRun.start + 1);
  return range;
}

/**
 * 选区相对**块起点**的原始文本偏移（左闭右开）。
 *
 * 直接用 Range 的克隆测长度，而不是自己遍历：`Range.toString()` 与
 * 选区命中同源，块内嵌任何内联节点（链接 / 代码 / 强调）都不会错位。
 */
export function domRangeOffsets(
  block: HTMLElement,
  range: Range,
): { start: number; end: number } | null {
  if (typeof document === "undefined") return null;
  try {
    const toStart = document.createRange();
    toStart.selectNodeContents(block);
    toStart.setEnd(range.startContainer, range.startOffset);

    const toEnd = document.createRange();
    toEnd.selectNodeContents(block);
    toEnd.setEnd(range.endContainer, range.endOffset);

    const start = toStart.toString().length;
    const end = toEnd.toString().length;
    return end > start ? { start, end } : null;
  } catch {
    // 选区边界已经不在块里（DOM 在两次事件之间被 React 重建）。
    return null;
  }
}
