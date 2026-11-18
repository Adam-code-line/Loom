/**
 * 评论锚点（团队协作方案 §5.1 + §十一-1，P1）。
 *
 * 文档块 id 是字符偏移的位置型 id（`blk_md_<at>`），前置编辑必漂移——
 * 已用回归锁进 `verify/doc-comments.test.ts`。所以评论定位不用块 id，
 * 挂**锚点三元组** (seq, kind, hash)：
 *
 *   - `seq`  块在 scanBlockSpans 序列中的下标（创建时的位置）；
 *   - `kind` 块类型（markdown / chart / canvas / …）；
 *   - `hash` 块原文（raw，含围栏符号）的 FNV-1a 指纹。
 *
 * 渲染层按 hash 对位：seq 位置 hash 相同 → 原位；全文找同 hash → 已移动；
 * 找不到 → 失配，评论降级为整篇评论显示。
 */

/** FNV-1a 32bit → 8 位 hex。够做"这块原文变没变"的指纹（非安全用途）。 */
export function blockHash(raw: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export interface CommentAnchor {
  seq: number;
  kind: string;
  hash: string;
}

/** 锚点解析结果：located=原位 / moved=全文对位成功 / lost=失配降级。 */
export type AnchorResolution =
  | { status: "located"; seq: number }
  | { status: "moved"; seq: number }
  | { status: "lost" };

/**
 * 把一条评论的锚点对到当前块序列上（currentHashes 是当前内容的
 * 逐块 hash 数组，与创建锚点时同一来源 `scanBlockSpans`）。
 */
export function resolveAnchor(
  anchor: CommentAnchor,
  currentHashes: string[],
): AnchorResolution {
  if (currentHashes[anchor.seq] === anchor.hash) {
    return { status: "located", seq: anchor.seq };
  }
  const moved = currentHashes.indexOf(anchor.hash);
  if (moved >= 0) return { status: "moved", seq: moved };
  return { status: "lost" };
}
