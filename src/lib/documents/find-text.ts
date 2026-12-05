/**
 * 文档内查找的纯文本层（D2）。
 *
 * 与 ProseMirror 解耦：这里只回答"一段文本里哪几段命中了"，再由调用方
 * 用 `TextSegment[]` 把文本下标映射回文档位置。这样查找逻辑能在 verify
 * 里直接断言，不依赖真实编辑器实例。
 */

export interface TextSegment {
  /** 该文本节点在**拼接文本**里的起点/终点。 */
  start: number;
  end: number;
  /** 该文本节点在 ProseMirror 文档里的起点（字符位置）。 */
  pmStart: number;
}

export interface FindRange {
  /** 命中在拼接文本里的起止下标（左闭右开）。 */
  start: number;
  end: number;
}

export interface FindMatch {
  /** ProseMirror 文档位置（左闭右开）。 */
  from: number;
  to: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 在一段文本里找全部非重叠命中。
 *
 * 用正则而不是 `indexOf` 循环：`i` 标志对大小写不敏感，且 `exec` 的
 * `index` 始终是**原字符串**下标（不受大小写折叠改变长度的影响）。
 */
export function findRanges(text: string, query: string, caseSensitive = false): FindRange[] {
  if (!query) return [];
  const re = new RegExp(escapeRegExp(query), caseSensitive ? "g" : "gi");
  const ranges: FindRange[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
    // 理论上 query 非空时 lastIndex 一定前进；这里仍兜底，避免零宽匹配死循环。
    if (match[0].length === 0) re.lastIndex += 1;
  }
  return ranges;
}

/**
 * 把拼接文本里的区间映射回 ProseMirror 位置。
 *
 * 命中可以跨多个文本节点（如 `Hello **world**` 里搜 "Hello world"），
 * 起点取第一个节点的偏移，终点取最后一个节点的偏移。跨出文本节点范围
 * （例如命中落在被跳过的内联原子之间）时返回 null，宁可漏跳也不给错位置。
 */
export function mapTextRange(
  segments: TextSegment[],
  range: FindRange,
): FindMatch | null {
  if (range.start >= range.end) return null;

  const startSeg = segments.find((seg) => range.start >= seg.start && range.start < seg.end);
  const endSeg = segments.find((seg) => range.end - 1 >= seg.start && range.end - 1 < seg.end);
  if (!startSeg || !endSeg) return null;

  return {
    from: startSeg.pmStart + (range.start - startSeg.start),
    to: endSeg.pmStart + (range.end - endSeg.start),
  };
}

/** 在一段拼接文本里找命中并映射成文档位置（过滤掉无法映射的）。 */
export function findMatchesInSegments(
  text: string,
  segments: TextSegment[],
  query: string,
  caseSensitive = false,
): FindMatch[] {
  const out: FindMatch[] = [];
  for (const range of findRanges(text, query, caseSensitive)) {
    const mapped = mapTextRange(segments, range);
    if (mapped) out.push(mapped);
  }
  return out;
}
