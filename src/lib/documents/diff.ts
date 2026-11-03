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
