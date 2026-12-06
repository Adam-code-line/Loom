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
  /**
   * 旧锚点（legacy）：块在 scanBlockSpans 序列里的下标。
   * 新锚点（块级）没有它——用 `kind + hash + quote` 定位。`seq` 缺省即新模型。
   */
  seq?: number;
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
  /**
   * 选区锚点 v3（可空）：选区在该块**归一化文本**中的起止偏移。
   *
   * 只在同一段引文在块里出现多次时用于挑出"是这一处"；不参与失配判定
   * ——块被大改时仍沿用 v2 的「原文已改」降级，不靠偏移硬猜位置。
   */
  start?: number;
  end?: number;
}

/**
 * 发表前的锚点草稿：seq 为空 = 整篇评论；带 quote/start/end = 选区评论。
 *
 * 与 `CommentAnchor` 的区别：这里没有 kind/hash（发表时才从当前块序列取，
 * 避免 UI 层各自拼三元组拼出自相矛盾的锚点）。
 */
export interface CommentAnchorDraft {
  /** 旧路径：块在 span 序列的下标；块级锚点为 null。 */
  seq: number | null;
  /**
   * 块级锚点（方案 B）：所在渲染块类型（code / paragraph / heading / list /
   * image / 富围栏 kind）。与 `blockSig` 一起取代 span 下标。
   */
  blockKind?: string;
  /** 块级锚点：块内容的稳定指纹（归一化文本 / 代码文本的 hash）。 */
  blockSig?: string;
  hint?: string;
  quote?: string;
  prefix?: string;
  suffix?: string;
  start?: number;
  end?: number;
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
  // 新块级锚点没有 seq，不能走 span 下标对位（由 DOM 层按引文/块指纹定位）。
  if (typeof anchor.seq !== "number") return { status: "lost" };
  const seq = anchor.seq;
  if (currentHashes[seq] === anchor.hash) {
    return { status: "located", seq };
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
          Math.abs(b - seq) < Math.abs(a - seq) ? b : a,
        );
        return { status: best === seq ? "located" : "moved", seq: best };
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

/* ── 选区锚点 v3：偏移计算与“引文在文本里是哪一处” ───────────────── */

/**
 * 归一化文本 + 每个归一化字符在原文里的下标。
 *
 * 归一化规则必须与 `normalizeAnchorText` 一致（还原 markdown 转义、去空白、
 * 小写），差别只在多带一张回映射表——高亮/定位需要把归一化后的命中位置
 * 换回原文（DOM 文本或 markdown 原文）的下标。
 */
export function normalizeWithMap(text: string): { text: string; map: number[] } {
  const chars: string[] = [];
  const map: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (/\s/.test(ch)) continue;
    // 与 normalizeAnchorText 的 `.replace(/\\([…])/g, "$1")` 同义：
    // 反斜杠只转义 markdown 符号，转义后那个符号仍参与归一化匹配。
    if (ch === "\\" && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!>|~]/.test(text[i + 1]!)) {
      i += 1;
      chars.push(text[i]!.toLowerCase());
      map.push(i);
      continue;
    }
    chars.push(ch.toLowerCase());
    map.push(i);
  }
  return { text: chars.join(""), map };
}

/** 把原文区间 [start, end) 换算成归一化文本里的偏移。 */
export function normalizedOffsets(
  text: string,
  start: number,
  end: number,
): { start: number; end: number } {
  const { map } = normalizeWithMap(text);
  let startNorm = 0;
  let endNorm = 0;
  for (const index of map) {
    if (index < start) startNorm += 1;
    if (index < end) endNorm += 1;
  }
  return { start: startNorm, end: Math.max(startNorm, endNorm) };
}

/** 纯文本引文：折叠空白、去首尾、截断（选区评论的 quote 来源）。 */
export function excerptFromText(text: string, max = 120): string | undefined {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat ? flat.slice(0, max) : undefined;
}

export interface SelectionAnchorFields {
  quote: string;
  prefix?: string;
  suffix?: string;
  /** 选区（裁掉首尾空白后）在块归一化文本中的起止偏移。 */
  start: number;
  end: number;
}

/**
 * 由「块文本 + 选区在块文本里的原始下标」生成锚点 v3 字段。
 *
 * quote/prefix/suffix 是**可读文本**（折叠空白），start/end 是归一化偏移：
 * 前者负责全文对位与展示，后者只负责“同一句话出现多次时挑哪一处”。
 */
export function anchorFieldsForSelection(
  blockText: string,
  start: number,
  end: number,
): SelectionAnchorFields | null {
  const from = Math.max(0, Math.min(start, blockText.length));
  const to = Math.max(from, Math.min(end, blockText.length));

  let left = from;
  let right = to;
  while (left < right && /\s/.test(blockText[left]!)) left += 1;
  while (right > left && /\s/.test(blockText[right - 1]!)) right -= 1;
  if (left >= right) return null;

  const quote = excerptFromText(blockText.slice(left, right));
  if (!quote) return null;

  const before = blockText.slice(Math.max(0, left - 40), left);
  const after = blockText.slice(right, right + 40);
  const prefix = excerptFromText(before, 80);
  const suffix = excerptFromText(after, 80);
  const offsets = normalizedOffsets(blockText, left, right);

  return {
    quote,
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
    start: offsets.start,
    end: offsets.end,
  };
}

export interface TextRange {
  /** 原文（传入的 text）下标，左闭右开。 */
  start: number;
  end: number;
}

/**
 * 在一段文本里找出锚点引文对应的那一段。
 *
 * 这是 v2 `resolveAnchor` 的块内版本：那边只回答“挂哪一块”，这里回答
 * “块里的哪一句”，供评论高亮与选区跳转。选择顺序：
 *   1. 全部命中里，前/后文都能对上的优先（同一句话出现多次时的主判据）；
 *   2. 仍有多处时，离创建时的归一化偏移（anchor.start）最近的一处；
 *   3. 没有偏移线索就取第一处——宁可高亮第一处，也不猜不存在的位置。
 */
export function locateQuoteRange(
  text: string,
  anchor: Pick<CommentAnchor, "quote" | "prefix" | "suffix" | "start">,
): TextRange | null {
  const quote = anchor.quote ? normalizeForMatch(anchor.quote) : "";
  if (!quote) return null;

  const norm = normalizeWithMap(text);
  const hits: number[] = [];
  let from = 0;
  while (from <= norm.text.length - quote.length) {
    const at = norm.text.indexOf(quote, from);
    if (at < 0) break;
    hits.push(at);
    from = at + Math.max(1, quote.length);
  }
  if (hits.length === 0) return null;

  const prefix = anchor.prefix ? normalizeForMatch(anchor.prefix) : "";
  const suffix = anchor.suffix ? normalizeForMatch(anchor.suffix) : "";
  let pool = hits;
  if (prefix || suffix) {
    const scored = hits.map((index) => {
      let score = 0;
      if (prefix && norm.text.slice(Math.max(0, index - prefix.length), index) === prefix) {
        score += 1;
      }
      if (suffix && norm.text.slice(index + quote.length, index + quote.length + suffix.length) === suffix) {
        score += 1;
      }
      return { index, score };
    });
    const best = Math.max(...scored.map((item) => item.score));
    if (best > 0) pool = scored.filter((item) => item.score === best).map((item) => item.index);
  }

  let chosen = pool[0]!;
  if (pool.length > 1 && typeof anchor.start === "number") {
    chosen = pool.reduce((best, index) =>
      Math.abs(index - anchor.start!) < Math.abs(best - anchor.start!) ? index : best,
    );
  }

  const start = norm.map[chosen]!;
  const end = norm.map[chosen + quote.length - 1]! + 1;
  return { start, end };
}

/* ── 块级锚点（方案 B）：渲染块指纹 + 类型 ───────────────────────── */

/** 旧锚点（带 span 下标）/ 新块级锚点（无下标）判别。 */
export function isLegacyAnchor(anchor: CommentAnchor): boolean {
  return typeof anchor.seq === "number";
}

/**
 * 渲染块的内容指纹：归一化文本的 FNV-1a hash。
 *
 * 只做"这是不是同一块"的粗对位（quote 才是主判据）；跨编辑/只读两面
 * 归一化口径一致，避免把空白差异算成不同块。
 */
export function blockSignature(text: string): string {
  return blockHash(normalizeAnchorText(text));
}

/**
 * BlockNote 的 `data-content-type` → 评论展示用的语义块类型。
 * 未知类型落到 markdown（按"一段正文"处理），不硬造新标签。
 */
export function bnContentTypeToKind(contentType: string): string {
  switch (contentType) {
    case "codeBlock":
      return "code";
    case "heading":
      return "heading";
    case "bulletListItem":
    case "numberedListItem":
    case "checkListItem":
      return "list";
    case "quote":
      return "quote";
    case "image":
      return "image";
    case "table":
      return "table";
    case "paragraph":
      return "paragraph";
    default:
      return "markdown";
  }
}

/** 只读面（react-markdown 输出）的 HTML 标签 → 语义块类型。 */
export function tagToBlockKind(tag: string): string {
  const name = tag.toLowerCase();
  if (name === "pre") return "code";
  if (name === "blockquote") return "quote";
  if (/^h[1-6]$/.test(name)) return "heading";
  if (name === "li") return "list";
  if (name === "table") return "table";
  if (name === "p") return "paragraph";
  if (name === "img") return "image";
  return "markdown";
}

/* ── 草稿 → 提交体（面板与就地浮层共用） ─────────────────────────── */

/** 旧锚点拼装需要的 span 序列（新块级锚点不用）。 */
export interface AnchorBuildContext {
  spanKinds: string[];
  spanHashes: string[];
  spanRaws: string[];
}

/** POST /comments 的 anchor 体：旧锚点带 seq，新块级锚点不带。 */
export interface CommentAnchorPayload {
  seq?: number;
  kind: string;
  hash: string;
  hint?: string;
  quote?: string;
  prefix?: string;
  suffix?: string;
  start?: number;
  end?: number;
}

/**
 * 把草稿拼成可提交的锚点。
 *
 * - 有 `blockKind`：块级锚点（方案 B），kind + 块指纹 + 引文，无 span 下标。
 * - 否则按旧路径：`seq` 非空且 span 齐了才成锚；没带 quote 时从 span 原文截。
 * - 整篇评论（seq=null 且无 blockKind）返回 null。
 */
export function buildAnchorPayload(
  draft: CommentAnchorDraft | null,
  ctx: AnchorBuildContext,
): CommentAnchorPayload | null {
  if (!draft) return null;

  if (draft.blockKind) {
    return {
      kind: draft.blockKind,
      hash: draft.blockSig ?? "",
      ...(draft.hint ? { hint: draft.hint } : {}),
      ...(draft.quote ? { quote: draft.quote } : {}),
      ...(draft.prefix ? { prefix: draft.prefix } : {}),
      ...(draft.suffix ? { suffix: draft.suffix } : {}),
      ...(draft.start !== undefined ? { start: draft.start } : {}),
      ...(draft.end !== undefined ? { end: draft.end } : {}),
    };
  }

  if (draft.seq === null || !ctx.spanKinds[draft.seq] || !ctx.spanHashes[draft.seq]) {
    return null;
  }
  const seq = draft.seq;
  const raw = ctx.spanRaws[seq];
  let quote = draft.quote;
  let prefix = draft.prefix;
  let suffix = draft.suffix;
  if (!quote && raw) {
    quote = excerptForAnchor(raw);
    const context = quote ? contextForAnchor(raw, quote) : {};
    prefix = context.prefix;
    suffix = context.suffix;
  }
  return {
    seq,
    kind: ctx.spanKinds[seq]!,
    hash: ctx.spanHashes[seq]!,
    ...(draft.hint ? { hint: draft.hint } : {}),
    ...(quote ? { quote } : {}),
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
    ...(draft.start !== undefined ? { start: draft.start } : {}),
    ...(draft.end !== undefined ? { end: draft.end } : {}),
  };
}
