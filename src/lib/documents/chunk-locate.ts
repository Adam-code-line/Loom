import { chunkDocument } from "@/lib/context/chunker";

/**
 * 文档页 `?chunk=<seq>` 的定位（A3 引用到片段）。
 *
 * 引用卡片给人一句 quote，但"这句话到底在哪一段"要靠 `DocumentChunk.seq`
 * 回到当前正文里重算一次——切分是确定性的（`chunkDocument` 纯函数），所以
 * 同一份 content 的 seq 稳定，文档改过则可能找不到原片段（渲染层降级为
 * 只展示 quote，不硬猜位置）。
 *
 * 纯函数零 IO：页面（RSC）与守卫测试共用同一口径。
 */

export interface LocatedChunk {
  seq: number;
  /** 块围栏 kind；普通段落为 "text"。 */
  kind: string;
  /** 片段全文（用于正文内高亮匹配的 needle 来源）。 */
  text: string;
  /** 引用卡片展示用的摘录（折叠空白 + 截断）。 */
  quote: string;
}

/** 引用摘录上限：与组包层 `CITATION_QUOTE_CHARS` 同量级，够认出是哪一段。 */
const QUOTE_CHARS = 160;

export function locateDocChunk(content: string, seq: number): LocatedChunk | null {
  if (!Number.isInteger(seq) || seq < 0) return null;
  const chunk = chunkDocument(content).find((item) => item.seq === seq);
  if (!chunk || !chunk.text.trim()) return null;
  const flat = chunk.text.replace(/\s+/g, " ").trim();
  return {
    seq: chunk.seq,
    kind: chunk.kind,
    text: chunk.text,
    quote: flat.length > QUOTE_CHARS ? `${flat.slice(0, QUOTE_CHARS)}…` : flat,
  };
}
