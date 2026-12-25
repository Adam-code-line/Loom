import { diffLines, diffStats, type DiffLine } from "@/lib/documents/diff";

/**
 * 提案签收时的「改动快照」（docs/05-对话与Agent/对话产出右栏联动方案.md §十）。
 *
 * 为什么不在读的时候现算：签收后文档还会继续被编辑，"当前正文 vs 提案正文"算出来的
 * diff 不再等于"这次改动改了什么"。所以在签收事务内用 before → after 快照一次，
 * 存进 `AgentProposal.appliedDiff`，产出「本次改动」读这一份。
 *
 * 纯模块（不碰 prisma / IO），客户端与服务端都能用。
 */

/** 存库的行数上限：全文对照走「打开文档」，不把整篇 diff 塞进提案表。 */
export const APPLIED_DIFF_MAX_LINES = 200;

export interface AppliedDiff {
  /** 签收前的标题（只改正文时与 titleTo 相同）。 */
  titleFrom: string;
  titleTo: string;
  added: number;
  removed: number;
  /** diff 超过上限被截断（UI 要诚实标注，不能假装完整）。 */
  truncated: boolean;
  lines: DiffLine[];
}

/**
 * 生成改动快照；标题与正文都没变时返回 null（调用方不写库）。
 * 只改标题时 `lines` 为空，靠 titleFrom / titleTo 表达。
 */
export function buildAppliedDiff(input: {
  titleFrom: string;
  titleTo: string;
  before: string;
  after: string;
  maxLines?: number;
}): AppliedDiff | null {
  const titleChanged = input.titleFrom.trim() !== input.titleTo.trim();
  const contentChanged = input.before !== input.after;
  if (!titleChanged && !contentChanged) return null;

  const maxLines = Math.max(1, input.maxLines ?? APPLIED_DIFF_MAX_LINES);
  const all = contentChanged ? diffLines(input.before, input.after) : [];
  const stats = diffStats(all);
  return {
    titleFrom: input.titleFrom,
    titleTo: input.titleTo,
    added: stats.added,
    removed: stats.removed,
    truncated: all.length > maxLines,
    lines: all.slice(0, maxLines),
  };
}

/** 单行文本的读取上限：坏数据也不让一条 diff 行撑爆界面。 */
const MAX_LINE_TEXT = 4000;

function nonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** 解析存库快照；任何损坏一律 null（调用方降级为"没有 diff 可看"）。 */
export function parseAppliedDiff(raw: string | null | undefined): AppliedDiff | null {
  if (!raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!json || typeof json !== "object") return null;
  const obj = json as Record<string, unknown>;
  if (!Array.isArray(obj.lines)) return null;

  const lines: DiffLine[] = [];
  for (const item of obj.lines) {
    if (!item || typeof item !== "object") continue;
    const line = item as Record<string, unknown>;
    const kind = line.kind;
    if (kind !== "same" && kind !== "add" && kind !== "del") continue;
    if (typeof line.text !== "string") continue;
    lines.push({ kind, text: line.text.slice(0, MAX_LINE_TEXT) });
  }

  return {
    titleFrom: typeof obj.titleFrom === "string" ? obj.titleFrom : "",
    titleTo: typeof obj.titleTo === "string" ? obj.titleTo : "",
    added: nonNegative(obj.added),
    removed: nonNegative(obj.removed),
    truncated: obj.truncated === true,
    lines,
  };
}

/** 是否有正文增减（只改标题时为 false，UI 不渲染空的 diff 区）。 */
export function appliedDiffHasBody(diff: AppliedDiff | null): boolean {
  return Boolean(diff && (diff.added > 0 || diff.removed > 0));
}

/** 标题是否变了（签收后条目要显示「旧 → 新」）。 */
export function appliedDiffRenamed(diff: AppliedDiff | null): boolean {
  return Boolean(diff && diff.titleFrom.trim() !== diff.titleTo.trim());
}
