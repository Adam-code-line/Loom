/**
 * 文档大纲（docs/03-文档系统与协作/文档功能体验与扩展方案.md D1）。
 *
 * 大纲**不新增存储**：标题块本来就在 markdown 里，这里只做派生——把
 * markdown 段里的 ATX 标题（`# 标题`）按文档顺序抽出来。围栏段整段跳过，
 * 所以代码块/图表里出现的 `#` 不会被误认成标题（切分规则与正文渲染同源）。
 *
 * 为什么单独成模块：它要被右栏/抽屉、Ctrl+F 之外的导航面共用，而且是
 * 纯函数——可以直接在 verify 里锁住"标题增删改后大纲实时变化"的行为。
 */

export interface OutlineItem {
  /** 文档顺序里的第几个标题（0 起）。DOM 对位与滚动都用它。 */
  index: number;
  /** 标题层级 1–6。 */
  level: number;
  /** 去掉行内标记后的可读标题文本。 */
  text: string;
  /** 标题在 content 里的起始偏移，仅作稳定 key / 调试线索。 */
  offset: number;
}

/** ATX 标题：`### 标题`（最多 6 个 #；`#` 后必须有空白或行尾）。 */
const ATX_RE = /^(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
/** 行尾可选的闭合井号：`## 标题 ##` → `标题`。 */
const CLOSING_HASHES_RE = /[ \t]+#+[ \t]*$/;

/**
 * 去掉标题里的行内 markdown 标记：`**粗**`、`*斜*`、`` `代码` ``、
 * `[文字](url)`、`~~删除~~`。大纲只需要"显示给人看的字"。
 */
export function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 围栏起始/结束行：最多 3 个前导空格 + 3 个以上的 ` 或 ~。 */
const FENCE_LINE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/**
 * 从文档内容派生大纲树（平铺顺序 + level，渲染层按 level 缩进即可）。
 *
 * 自己逐行扫描而不是复用 `scanBlockSpans`：后者只认 Loom 的**类型化围栏**
 * （chart/canvas…），普通代码块 ```ts 会被当成 markdown 段——里面的
 * `# 注释` 就会变成大纲里的假标题。大纲必须跳过**所有**围栏代码块。
 */
export function buildOutline(content: string): OutlineItem[] {
  if (!content) return [];
  const items: OutlineItem[] = [];

  /** 当前是否在围栏里，以及开启围栏的字符/长度（结束行必须同字符且不短于它）。 */
  let fence: { char: string; length: number } | null = null;
  let lineStart = 0;

  for (const line of content.split("\n")) {
    const raw = line.endsWith("\r") ? line.slice(0, -1) : line;
    const fenceMatch = FENCE_LINE_RE.exec(raw);

    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence.char && fenceMatch[1].length >= fence.length) {
        // 结束行必须只有围栏符号与空白；否则仍是围栏内容。
        if (fenceMatch[2].trim() === "") fence = null;
      }
      lineStart += line.length + 1;
      continue;
    }

    if (fenceMatch) {
      fence = { char: fenceMatch[1][0], length: fenceMatch[1].length };
      lineStart += line.length + 1;
      continue;
    }

    const match = ATX_RE.exec(raw);
    if (match) {
      const level = match[1].length;
      const text = stripInlineMarkdown((match[2] ?? "").replace(CLOSING_HASHES_RE, ""));
      if (text) {
        items.push({ index: items.length, level, text, offset: lineStart });
      }
    }
    lineStart += line.length + 1;
  }

  return items;
}
