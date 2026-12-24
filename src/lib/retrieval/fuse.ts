import { RRF_K } from "./limits";

/**
 * RRF（Reciprocal Rank Fusion）融合——纯函数零 IO。
 *
 * 两路各自的（docId → 名次）按 `1/(k+rank)` 加和：只看名次不看分数，
 * 所以词法（ts_rank）与向量（余弦）两套不同量纲的分数不用先归一化。
 * 融合不依赖任何 IO，所以能被 `verify/doc-chunks.test.ts` 直接测。
 */
export function fuseRanks(
  lexical: string[],
  vector: string[],
): Array<{ id: string; score: number }> {
  const scores = new Map<string, number>();
  const add = (id: string, rank: number) => {
    scores.set(id, (scores.get(id) ?? 0) + 1 / (RRF_K + rank));
  };
  lexical.forEach((id, index) => add(id, index + 1));
  vector.forEach((id, index) => add(id, index + 1));
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score);
}
