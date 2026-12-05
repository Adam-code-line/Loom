/**
 * 行级 diff（版本对比用）。
 *
 * 为什么不引 `diff` 包：这里只需要"按行看增删"，LCS 的表格版 60 行就够，
 * 而且能被单测直接喂字符串。多一个依赖就要多一份升级/安全面的维护。
 *
 * 复杂度 O(n·m)：文档是几百到几千行，1000×1000 的表格也就 1M 次比较（几毫秒）。
 * 任一侧超过 `MAX_LINES` 就降级成"整段替换"——给用户看一万行红绿没有意义，
 * 反而会把浏览器卡住。
 */

export type DiffKind = "same" | "add" | "del";

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

/** 超过这个行数不再算 LCS（两侧任一侧）。 */
export const MAX_LINES = 1500;

export function diffLines(before: string, after: string): DiffLine[] {
  if (before === after) {
    return before.length === 0 ? [] : [{ kind: "same", text: before }];
  }

  // `"".split("\n")` 是 `[""]`，会把"空文档"当成一个空行，diff 里凭空多一条删除。
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");

  if (a.length > MAX_LINES || b.length > MAX_LINES) {
    return [
      { kind: "del", text: before },
      { kind: "add", text: after },
    ];
  }

  const n = a.length;
  const m = b.length;
  // lcs[i][j] = a[i..] 与 b[j..] 的最长公共子序列长度。Uint16 够用（已限行数）。
  const lcs: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i][j] =
        a[i] === b[j]
          ? lcs[i + 1][j + 1] + 1
          : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ kind: "del", text: a[i] });
      i += 1;
    } else {
      out.push({ kind: "add", text: b[j] });
      j += 1;
    }
  }
  while (i < n) {
    out.push({ kind: "del", text: a[i] });
    i += 1;
  }
  while (j < m) {
    out.push({ kind: "add", text: b[j] });
    j += 1;
  }

  return out;
}

export interface DiffStats {
  added: number;
  removed: number;
}

export function diffStats(lines: DiffLine[]): DiffStats {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.kind === "add") added += 1;
    if (line.kind === "del") removed += 1;
  }
  return { added, removed };
}

/** 与当前不同的行数（不含 same）。 */
export function diffChangeCount(lines: DiffLine[]): number {
  return lines.reduce((n, line) => (line.kind === "same" ? n : n + 1), 0);
}

/** 折叠视图的一段：可见行，或被折叠的连续未改动行区间 [from, to)。 */
export type CollapsedDiffLine =
  | { type: "line"; kind: DiffKind; text: string; index: number }
  | { type: "gap"; from: number; to: number };

/**
 * 未改动段折叠（§6.3）：改动行上下各留 `context` 行，长距离的相同行
 * 收成一段 gap（UI 需要一个「展开」按钮 + 原始 lines 的切片）。
 *
 * 全部相同（无改动）时返回一整段——调用方必须单独处理"这一版与当前一致"，
 * 不要把它渲染成"折叠了 N 行"的假象。
 */
export function collapseDiff(lines: DiffLine[], context = 3): CollapsedDiffLine[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  let hasChange = false;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].kind === "same") continue;
    hasChange = true;
    const from = Math.max(0, i - context);
    const to = Math.min(lines.length, i + context + 1);
    for (let j = from; j < to; j++) keep[j] = true;
  }
  if (!hasChange) {
    return lines.map((line, index) => ({
      type: "line" as const,
      kind: line.kind,
      text: line.text,
      index,
    }));
  }

  const out: CollapsedDiffLine[] = [];
  let i = 0;
  while (i < lines.length) {
    if (keep[i]) {
      out.push({ type: "line", kind: lines[i].kind, text: lines[i].text, index: i });
      i += 1;
      continue;
    }
    const from = i;
    while (i < lines.length && !keep[i]) i += 1;
    out.push({ type: "gap", from, to: i });
  }
  return out;
}

export interface WordSegment {
  kind: DiffKind;
  text: string;
}

export interface WordDiff {
  before: WordSegment[];
  after: WordSegment[];
}

/** 词元：中文按字、拉丁按连续词、空白保留（重建原文不丢空格）。 */
function wordTokens(text: string): string[] {
  return text.match(/[\u3400-\u9fff]|[A-Za-z0-9_]+|\s+|[^\s]/g) ?? [];
}

const MAX_WORD_TOKENS = 600;

function pushSegment(list: WordSegment[], kind: DiffKind, text: string) {
  const last = list[list.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
  } else {
    list.push({ kind, text });
  }
}

/**
 * 行内词级 diff（§6.3）：在行级 diff 的 add/del 行上再比一次词元，
 * 只给"改了几个词"提供更细的红绿，不改变行级结论。
 *
 * 任一侧词元超过上限就退回整行（与行级 MAX_LINES 同一思路：不能为了
 * 高亮把浏览器卡住）。
 */
export function diffWords(before: string, after: string): WordDiff {
  const a = wordTokens(before);
  const b = wordTokens(after);
  if (a.length > MAX_WORD_TOKENS || b.length > MAX_WORD_TOKENS) {
    return {
      before: before ? [{ kind: "del", text: before }] : [],
      after: after ? [{ kind: "add", text: after }] : [],
    };
  }

  const n = a.length;
  const m = b.length;
  const lcs: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] =
        a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const beforeSegments: WordSegment[] = [];
  const afterSegments: WordSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pushSegment(beforeSegments, "same", a[i]);
      pushSegment(afterSegments, "same", b[j]);
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      pushSegment(beforeSegments, "del", a[i]);
      i += 1;
    } else {
      pushSegment(afterSegments, "add", b[j]);
      j += 1;
    }
  }
  while (i < n) {
    pushSegment(beforeSegments, "del", a[i]);
    i += 1;
  }
  while (j < m) {
    pushSegment(afterSegments, "add", b[j]);
    j += 1;
  }

  return { before: beforeSegments, after: afterSegments };
}
