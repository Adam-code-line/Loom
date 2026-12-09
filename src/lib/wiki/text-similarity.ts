import { uniqueTokens } from "@/lib/search/tokenize";

/**
 * 段落切分与词法相似度（纯函数，零 IO）。
 *
 * 从 `upsert.ts` 抽出：矛盾检测（`conflict.ts`）与段落去重（`upsert.ts`）
 * 必须用同一套切分与相似度口径，否则"被判重"和"被判冲突"会互相打架。
 * upsert 侧保留原导出名（`splitParagraphs` / `tokenOverlap`），
 * 既有测试与调用点不动。
 */

/** markdown 空行分节；首尾空白段落丢弃。 */
export function splitParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function tokenSet(text: string): Set<string> {
  return new Set(uniqueTokens(text));
}

/**
 * 相似度：Jaccard 对"复述时多说几个字"太苛刻（bigram 并集随措辞膨胀，
 * 复述句往往落不进阈值），这里用 **overlap 系数**（交集 / 较小集合）——
 * 短的那段基本被长的那段覆盖即判重，对长度差稳健。空集合记 0。
 */
export function tokenOverlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let inter = 0;
  for (const t of small) if (large.has(t)) inter += 1;
  return inter / small.size;
}
