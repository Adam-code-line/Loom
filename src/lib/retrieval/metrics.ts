/**
 * 检索评测指标（A1）——纯函数零 IO。
 *
 * 为什么单独成模块：检索"改好还是改坏"必须可计算，否则每次动 chunker / RRF /
 * 注入阈值都只能靠感觉（见 `docs/00-总览与理念/对标WeKnora与screenpipe的第二大脑补全方向.md` §五 A1）。
 * 指标口径只此一份，脚本 `scripts/eval-retrieval.ts` 与守卫 `verify/retrieval-eval.test.ts`
 * 都消费它（§7.2-14 单一来源）。
 *
 * 不引第三方评测库：需要的就是 recall / MRR / 命中率三个量，手写二十行比引一套
 * 评测框架更可控（B3 允许的"引入成本高于收益"情形）。
 */

/** 默认看前 K 条：与注入链实际取数规模同量级（普通文档最多 3 篇 + 编译层 2 篇）。 */
export const DEFAULT_EVAL_K = 10;

/** 一条待评的查询：期望命中的 docId 集合（黄金集里由标题锚解析而来）。 */
export interface EvalCaseInput {
  query: string;
  expected: string[];
}

/** 单个用例的评测结果。 */
export interface CaseResult {
  query: string;
  expected: string[];
  /** 实测顺序（文档 id，按检索返回顺序）。 */
  ranked: string[];
  k: number;
  /** 前 K 条覆盖了多少期望文档（0–1）。 */
  recall: number;
  /** 前 K 条是否命中至少一篇期望文档。 */
  hit: boolean;
  /** 第一篇期望文档的名次倒数（第一名 = 1，第二名 = 0.5，未命中 = 0）。 */
  rr: number;
  /** 第一篇期望文档的名次（1 起），未命中为 null。 */
  firstHitRank: number | null;
}

/** 一批用例的汇总。 */
export interface EvalSummary {
  /** 参与评分的用例数（期望集合非空的才计入）。 */
  cases: number;
  k: number;
  /** 平均 recall@k。 */
  recall: number;
  /** 命中率（前 K 条至少命中一篇的比例）。 */
  hitRate: number;
  /** 平均 MRR。 */
  mrr: number;
  /** 空结果用例占比——检索"什么都没搜到"是最难排查的失效。 */
  emptyRate: number;
  /** 完全没命中的用例（hit === false），排查时按顺序看这些。 */
  misses: string[];
}

/**
 * 评测单条用例。期望集合为空（黄金集锚没解析出来）时返回 null——
 * **不能当 0 分计入均值**，否则黄金集写错会伪装成"检索变差"。
 */
export function evaluateCase(
  input: EvalCaseInput,
  ranked: string[],
  k: number = DEFAULT_EVAL_K,
): CaseResult | null {
  const expected = [...new Set(input.expected)];
  if (expected.length === 0) return null;

  // 名次按"去重后的顺序"算：检索返回重复 id 本身是 bug，评估时若照抄重复项，
  // recall 会超过 1。去重不改变「谁先出现」的语义，只保证分母/分子可比。
  const topK = [...new Set(ranked)].slice(0, Math.max(0, k));
  const expectedSet = new Set(expected);
  const hitIds = topK.filter((id) => expectedSet.has(id));

  let firstHitRank: number | null = null;
  for (let i = 0; i < topK.length; i += 1) {
    if (expectedSet.has(topK[i])) {
      firstHitRank = i + 1;
      break;
    }
  }

  return {
    query: input.query,
    expected,
    ranked,
    k,
    recall: expected.length === 0 ? 0 : hitIds.length / expected.length,
    hit: hitIds.length > 0,
    rr: firstHitRank === null ? 0 : 1 / firstHitRank,
    firstHitRank,
  };
}

/** 汇总一批结果；空批次返回 null（避免 NaN 冒充"0 分"）。 */
export function summarizeEval(results: CaseResult[], k: number = DEFAULT_EVAL_K): EvalSummary | null {
  if (results.length === 0) return null;
  const sum = (pick: (r: CaseResult) => number) => results.reduce((acc, r) => acc + pick(r), 0);
  return {
    cases: results.length,
    k,
    recall: sum((r) => r.recall) / results.length,
    hitRate: sum((r) => (r.hit ? 1 : 0)) / results.length,
    mrr: sum((r) => r.rr) / results.length,
    emptyRate: sum((r) => (r.ranked.length === 0 ? 1 : 0)) / results.length,
    misses: results.filter((r) => !r.hit).map((r) => r.query),
  };
}

/** 把 0–1 的比例打成百分比文本（报告与终端共用，避免两处各写一遍格式）。 */
export function formatRate(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}
