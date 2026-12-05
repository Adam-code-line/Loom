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
  /**
   * 引文锚点 v2（可空，旧评论没有）：可读引文 + 前后文。
   *
   * 为什么加：旧的 (seq, kind, hash) 依赖整块原文指纹，块内任何一处改动
   * 都会失配。引文只要"被评论的那句话"还在，就能全文重新对位；前后文
   * 用来消歧（同一句话出现多次时挑上下文更接近的那块）。
   */
  quote?: string;
  prefix?: string;
  suffix?: string;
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
  currentRaws?: string[],
): AnchorResolution {
  if (currentHashes[anchor.seq] === anchor.hash) {
    return { status: "located", seq: anchor.seq };
  }

  // 引文锚点优先：段落被前置插入/轻微改写时，整块 hash 会变，但引文还在。
  if (anchor.quote && currentRaws && currentRaws.length > 0) {
    const needle = normalizeAnchorText(anchor.quote);
    if (needle) {
      let hits: number[] = [];
      for (let i = 0; i < currentRaws.length; i++) {
        if (normalizeAnchorText(currentRaws[i]).includes(needle)) hits.push(i);
      }
      // 多处命中时用前后文再筛一刀（阈值放宽到包含即可，容忍少量编辑）。
      if (hits.length > 1 && anchor.prefix) {
        const prefix = normalizeAnchorText(anchor.prefix);
        if (prefix) {
          const narrowed = hits.filter((i) =>
            normalizeAnchorText(currentRaws[i]).includes(prefix),
          );
          if (narrowed.length > 0) hits = narrowed;
        }
      }
      if (hits.length > 0) {
        // 仍有多处：取离原 seq 最近的一处，不硬猜「唯一」。
        const best = hits.reduce((a, b) =>
          Math.abs(b - anchor.seq) < Math.abs(a - anchor.seq) ? b : a,
        );
        return { status: best === anchor.seq ? "located" : "moved", seq: best };
      }
    }
  }

  const moved = currentHashes.indexOf(anchor.hash);
  if (moved >= 0) return { status: "moved", seq: moved };
  return { status: "lost" };
}

/**
 * 从块原文里提取一段**可读引文**（引文锚点 v2 的 quote）。
 * 围栏符号 / 标题井号 / 多余空白都抹掉——它是给人看的位置线索，
 * 也是全文匹配的 needle；保留 markdown 符号只会让匹配与展示都变差。
 */
export function excerptForAnchor(raw: string, max = 120): string | undefined {
  const text = raw
    // 围栏行（```ts / ```）整行去掉；引文不该带代码块定界符。
    .split("\n")
    .filter((line) => !/^\s*```/.test(line))
    .join("\n")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return text ? text.slice(0, max) : undefined;
}

/** 引文的前后文（截 40 字）：同一句话出现多次时用来消歧。 */
export function contextForAnchor(
  raw: string,
  quote: string,
): { prefix?: string; suffix?: string } {
  const flat = raw.replace(/\s+/g, " ");
  const idx = flat.indexOf(quote);
  if (idx < 0) return {};
  const prefix = flat.slice(Math.max(0, idx - 40), idx).trim();
  const suffix = flat.slice(idx + quote.length, idx + quote.length + 40).trim();
  return {
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
  };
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
