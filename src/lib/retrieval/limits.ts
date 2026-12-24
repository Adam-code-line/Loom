/**
 * 检索取数上限的唯一来源（R1 收口）。
 *
 * 这些数字原先散在 `documents/search.ts`（融合池 / 向量 K / RRF 常数 / 每篇片段数）
 * 与 `context-pack-render.ts`（每篇片段数）两处，改一个"多给一点片段"要同时改两边，
 * 还有一处只靠注释"与检索层对齐"（B5）。收口后 `recall` 与 `pack-render` 同读这里。
 *
 * 与 `wiki/limits.ts` 同一思路：**上限不是业务全集**（AGENTS §7.2-17），
 * 它们只决定"取多少"，返回结果该标 truncated 的地方由调用方如实标注。
 */

/** 词法路进融合的条数：多取一些再融合，翻页 beyond 这个池子的排序退回词法序。 */
export const FUSION_POOL = 50;

/** 向量路 chunk topK。 */
export const VECTOR_K = 40;

/** RRF 常数（Cormack et al. 2009 的默认值）。 */
export const RRF_K = 60;

/** 每篇文档带几段命中片段（检索取片段与组包渲染同一口径）。 */
export const CHUNKS_PER_DOC = 2;

/**
 * 重排候选窗口（A2）：只对融合序前 N 条做一次 LLM 打分。
 * 窗口越大越准也越贵——按 A1 指标调，不要凭感觉加。
 */
export const RERANK_CANDIDATES = 12;

/** 重排后取前 N 条置顶，其余候选保持原相对顺序（分页不受影响）。 */
export const RERANK_TOP = 5;
