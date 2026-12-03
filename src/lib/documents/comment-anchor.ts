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
  /**
   * 旁注行展示位置线索（P1.5）：评论挂在哪个具体段落下的归一化块文本。
   * 三元组只精确到 span（markdown 大段），没有它纯文本文档的旁注行只能
   * 挂 span 首块（视觉上"跑到文档顶上"）。可空——旧评论没有，渲染层
   * 降级挂 span 首块；块编辑后对不上同样降级，不影响锚点定位本身。
   */
  hint?: string;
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

/**
 * 归一化一段 markdown，供"悬停块 → span 对位"与"旁注行 hint 比对"：
 * 去转义符号（BlockNote 的 lossy 序列化会加 `\*` 这类转义）、去空白、
 * 小写。列表符号（- vs *）与缩进差异在去空白后仍然不等——对不上就
 * 返回 null 降级为整篇评论，不硬猜。
 */
export function normalizeAnchorText(text: string): string {
  return text
    .replace(/\\([\\`*_{}[\]()#+\-.!>|~])/g, "$1")
    .toLowerCase()
    .replace(/\s+/g, "");
}

/** 内部沿用旧名，语义同上（本文件内使用）。 */
const normalizeForMatch = normalizeAnchorText;

/**
 * 生成旁注行展示位置线索（blockHint 列）：评论挂在哪个具体段落下的
 * 归一化块文本。发表时取悬停块的 markdown 归一化，展示时逐块归一化
 * 后比对。空串返回 undefined（整篇评论 / 空块没有位置可挂）。
 */
export function blockHintFor(blockMarkdown: string): string | undefined {
  const norm = normalizeForMatch(blockMarkdown);
  return norm ? norm.slice(0, 200) : undefined;
}

/** 展示侧比对：两段归一化文本是否指同一块。相等最可信；hint 被截断
 * （>200 字的长块）或块有轻微编辑时用"块包含 hint"兜底，且 hint 要够长
 * （≥12 字符）——同 span 里的短列表项互为子串太容易，宁缺毋滥。 */
export function hintMatches(hint: string, blockNorm: string): boolean {
  if (!hint || !blockNorm) return false;
  if (hint === blockNorm) return true;
  return hint.length >= 12 && blockNorm.includes(hint);
}

/**
 * 把一个 BlockNote 块还原出的 markdown 对位回 span 序列，得到锚点 seq。
 *
 * BlockNote 编辑面没有 span 下标的概念（悬停的 DOM 块先经
 * `bnBlocksToDoc([block])` 还原成 markdown 才进这里）。对位策略：
 *   1. 归一化后**完全相等**的 span 最可信，直接取；
 *   2. 退而求其次取第一个**包含**它的 span（列表项 → 所在列表 span、
 *      段落 → 所在 markdown 段都是这种形态）；
 *   3. 都没有 → null，调用方降级为整篇评论。
 */
export function matchSpanSeqForBlock(
  blockMarkdown: string,
  spanRaws: string[],
): number | null {
  const needle = normalizeForMatch(blockMarkdown);
  if (!needle) return null;
  let partial: number | null = null;
  for (let seq = 0; seq < spanRaws.length; seq++) {
    const hay = normalizeForMatch(spanRaws[seq]);
    if (!hay) continue;
    if (hay === needle) return seq;
    if (partial === null && hay.includes(needle)) partial = seq;
  }
  return partial;
}
