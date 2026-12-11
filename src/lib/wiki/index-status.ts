import { contentHash } from "./content-hash";

/**
 * 索引页的「自动维护是否仍然有效」判据（纯函数，零 IO）。
 *
 * 抽成独立模块的原因：两个消费方必须同一口径——
 *   - 写入点 `ensure-index.ts` 据此决定冻结还是覆盖；
 *   - 读取层 `load.ts` 据此在 Wiki 维护区显示「已冻结」。
 * 放在 ensure-index 里会让 load → ensure-index → load 形成循环依赖。
 */

export type IndexPageFreezeState = "ok" | "edited" | "legacy";

/**
 *   - `edited`：有生成记录，但当前正文哈希与记录不一致 → 人改过；
 *   - `legacy`：没有生成记录却有正文 → 旧页 / 人工页，接管会覆盖人写的内容；
 *   - `ok`：可覆盖（空正文的旧页也算——没有内容可丢）。
 */
export function indexPageFreezeState(row: {
  content: string;
  derivedHash: string;
}): IndexPageFreezeState {
  if (!row.derivedHash) return row.content.trim() ? "legacy" : "ok";
  return contentHash(row.content) === row.derivedHash ? "ok" : "edited";
}
