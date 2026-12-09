/**
 * 标题归一与相似度（纯函数，零 IO）。
 *
 * 从 `lint.ts` 抽出（Wiki 能力补强 P0-1）：摄入侧的近似标题归并也要用同一套
 * 判据——体检与摄入各写一份，口径必然漂移。lint 侧保留同名 re-export，
 * 既有调用点与测试不动。
 */

/** 标题近似门槛（Dice 系数；归一化后相同直接记 1）。 */
export const TITLE_DUPLICATE_THRESHOLD = 0.75;

/** 归一：小写 + 去掉空白、标点与符号（中文标点同样处理）。 */
export function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

/**
 * 标题相似度：归一化后相同记 1；否则按字符 bigram 的 Dice 系数。
 * 单字标题没有 bigram，退化为 0（避免"前"与"钱"被报成重复）。
 */
export function titleSimilarity(a: string, b: string): number {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const grams = (s: string): Set<string> => {
    const out = new Set<string>();
    for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2));
    return out;
  };
  const ga = grams(na);
  const gb = grams(nb);
  if (ga.size === 0 || gb.size === 0) return 0;
  let inter = 0;
  for (const g of ga) if (gb.has(g)) inter += 1;
  return (2 * inter) / (ga.size + gb.size);
}
