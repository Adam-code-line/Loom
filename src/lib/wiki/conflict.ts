import { tokenOverlap, tokenSet } from "./text-similarity";

/**
 * 矛盾候选检测（Wiki 能力补强 P0-2，纯函数，零 IO）。
 *
 * 目标不是"替人裁决"，而是把**同一主题、相反结论**的段落找出来，让
 * `wiki_upsert` 在并入时留下人可见的「待确认」标记，而不是照单追加。
 * 判据是确定性的三条信号，宁可漏报、不可乱报：
 *   1. **数值冲突**：词面高度重合，但数字/百分比/日期不一致；
 *   2. **极性冲突**：词面高度重合，但一个是否定句、一个是肯定句；
 *   3. **反义冲突**：词面高度重合，且分别命中一组反义动作词
 *      （增加/减少、支持/反对…）。
 *
 * 全部纯函数：verify/wiki-conflict.test.ts 直测，不连库、不调模型。
 */

export type ConflictKind = "numeric" | "polarity" | "conclusion";

export interface ConflictSignal {
  kind: ConflictKind;
  /** 人话原因（直接进标记行与体检报告）。 */
  detail: string;
}

export interface ParagraphConflict extends ConflictSignal {
  /** 已有段落（被对照的一方）。 */
  existing: string;
  /** 新段落。 */
  incoming: string;
}

/** 词面重合门槛：低于它不可能是"同一句话的两种说法"，直接不判。 */
export const CONFLICT_OVERLAP_MIN = 0.55;

/** 否定词：出现任一即视为否定极性。 */
const NEGATION_RE = /(不|无|未|没有|禁止|避免|拒绝|无需|不必|不能|不要)/;

/** 反义动作对：两边各命中不同一侧才判反义冲突。 */
const ANTONYM_PAIRS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/增加|上升|提高|增长|扩大/, /减少|下降|降低|缩小|缩减/],
  [/支持|推荐|建议采用|允许/, /反对|不建议|禁止|拒绝|不应/],
  [/本地优先/, /云端优先/],
  [/集中式|统一管理/, /分布式|去中心化/],
];

/** 提取数字（含百分比与小数）；日期按 2026-12-09 整体保留。 */
export function extractNumbers(text: string): string[] {
  const out = new Set<string>();
  for (const match of text.match(/\d{4}-\d{1,2}-\d{1,2}|\d+(?:[.,]\d+)?%?/g) ?? []) {
    out.add(match.replace(/,/g, ""));
  }
  return [...out];
}

function hasNegation(text: string): boolean {
  return NEGATION_RE.test(text);
}

/** 命中哪一组反义词、以及命中哪一侧（1=左，2=右）。 */
function antonymHit(text: string): { pair: number; side: 1 | 2 } | null {
  for (let i = 0; i < ANTONYM_PAIRS.length; i += 1) {
    const [left, right] = ANTONYM_PAIRS[i];
    if (left.test(text)) return { pair: i, side: 1 };
    if (right.test(text)) return { pair: i, side: 2 };
  }
  return null;
}

/** 数字集合是否等价（顺序无关）。 */
function sameNumberSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((n) => set.has(n));
}

/**
 * 两段是否构成矛盾候选。overlap 低于门槛直接返回 null（调用方通常已经知道
 * 是近似段落，这里再做一次自洽校验，避免被别处误用）。
 */
export function detectConflict(
  existing: string,
  incoming: string,
  overlapMin: number = CONFLICT_OVERLAP_MIN,
): ConflictSignal | null {
  const overlap = tokenOverlap(tokenSet(existing), tokenSet(incoming));
  if (overlap < overlapMin) return null;

  const numbersA = extractNumbers(existing);
  const numbersB = extractNumbers(incoming);
  if (numbersA.length > 0 && numbersB.length > 0 && !sameNumberSet(numbersA, numbersB)) {
    return {
      kind: "numeric",
      detail: `数值不一致：${numbersA.join(" / ")} ≠ ${numbersB.join(" / ")}`,
    };
  }

  const negA = hasNegation(existing);
  const negB = hasNegation(incoming);
  if (negA !== negB) {
    return {
      kind: "polarity",
      detail: `结论极性相反：${negA ? "否定" : "肯定"} ≠ ${negB ? "否定" : "肯定"}`,
    };
  }

  const hitA = antonymHit(existing);
  const hitB = antonymHit(incoming);
  if (hitA && hitB && hitA.pair === hitB.pair && hitA.side !== hitB.side) {
    return { kind: "conclusion", detail: "命中相反方向的结论词" };
  }

  return null;
}

/** 冲突标记行（写进正文的「待确认」提示；调用方负责放在段末）。 */
export function conflictMarker(
  signal: ConflictSignal,
  counterpart = "本文已有说法",
): string {
  return `> ⚠ 与${counterpart}不一致，待确认（${signal.detail}）`;
}
