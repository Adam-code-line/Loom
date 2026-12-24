import { CHUNKS_PER_DOC } from "./limits";

/**
 * 上下文包的纯渲染与裁剪（P2 §5.1 的 L2 闸门）。
 *
 * 独立成文件是为了 verify 可测：渲染是纯函数，而 `pack.ts` 还带着
 * prisma 与检索依赖——测试只测裁剪逻辑时不应拉进数据库。
 *
 * R1 收口：从 `lib/chat/context-pack-render.ts` 搬入（只搬不改）；
 * 每篇片段数改从 `./limits` 取，与召回层的切片口径同一个常量。
 */

/** 一篇文档在包里的全部素材（元数据 + 命中片段）。 */
export interface PackSource {
  docId: string;
  title: string;
  docKind: string | null;
  tags: string[];
  summary: string | null;
  /** 命中片段：seq 是 `DocumentChunk.seq`（A3 引用到片段要用它定位）。 */
  chunks: PackChunk[];
  /**
   * 编译知识标记（智库实施方案 任务 0.2）：true = 这篇是主题页/索引页
   * （docKind ∈ index/synthesis 的检索命中，组包时置顶）。缺省按原始文档处理。
   */
  wiki?: boolean;
  /**
   * 编译页全文（P2-1 small-to-big）：仅 top1 编译页由组包层填入。
   * 有值时按预算截取整页，优先于 chunks——主题页的价值是"跨文档已综合"，
   * 只给 2 个片段会把这个价值抹掉。
   */
  full?: string;
}

/** 一条命中片段：seq 与 `DocumentChunk.seq` 对齐（从检索层一路带上来）。 */
export interface PackChunk {
  seq: number;
  text: string;
}

/** 组包结果：text 为 null 表示什么都不注（L0 空 / 预算挤不出）。 */
export interface ContextPackCitationChunk {
  /** 文档内片段序号（`DocumentChunk.seq`），对应 `/docs/<id>?chunk=<seq>`。 */
  seq: number;
  /** 片段原文摘录（供引用卡片展示；不是全文）。 */
  quote: string;
}

export interface ContextPackCitation {
  docId: string;
  title: string;
  /** 是否编译知识（主题页/索引页）。 */
  wiki: boolean;
  /** 该篇**附带**的命中片段数（含被预算裁掉、未进正文的片段）。 */
  chunks: number;
  /** 实际进入正文的片段（A3）：被预算裁掉的片段不会出现在这里。 */
  refs: ContextPackCitationChunk[];
}

export interface ContextPack {
  text: string | null;
  docIds: string[];
  /** 裁剪统计（进 context.inject 事件用）。 */
  chars: number;
  droppedChunks: number;
  droppedDocs: number;
  /** 本次检索走的是混合还是纯词法（站外 get_context 如实标注）。 */
  mode?: "hybrid" | "lexical";
  /** 实际进入包内的来源清单（按渲染顺序，已剔除被预算丢掉的文档）。 */
  citations: ContextPackCitation[];
}

/** 文档级行（标题+类型+标签+摘要）的字符预算：超了也至少保骨架行。 */
export const DOC_LINE_BUDGET = 220;

/** 引用摘录的字符上限：够展示"是哪一段"，又不把引用卡片变成正文。 */
export const CITATION_QUOTE_CHARS = 120;

/**
 * 包预算（字符）。`CONTEXT_PACK_MAX_CHARS` 可调；中文按 ≈2 字符/token 保守换算，
 * 默认 4500 字符 ≈ 3K token（§5.1 的"预算默认 ≤3K token，env 可调"）。
 */
export function contextPackBudgetChars(): number {
  const raw = Number(process.env.CONTEXT_PACK_MAX_CHARS);
  return Number.isFinite(raw) && raw > 200 ? raw : 4500;
}

/**
 * top1 编译页最多占用剩余预算的比例（P2-1）。
 * 默认 0.6：整页先给，但绝不把同批原始片段全部挤掉；`WIKI_FULL_PAGE_RATIO` 可调。
 */
export function wikiFullPageRatio(): number {
  const raw = Number(process.env.WIKI_FULL_PAGE_RATIO);
  if (!Number.isFinite(raw)) return 0.6;
  return Math.min(0.9, Math.max(0.2, raw));
}

/**
 * 整页截取（段落/小节感知）：优先保留「## 结论」整节，再按小节首段补足预算，
 * 最后硬截。比"从头硬截 N 字"更可能在预算内保留结论。
 */
export function clipFullPage(content: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (content.length <= maxChars) return content;

  const sections = content.split(/^## /m);
  const head = sections.shift() ?? "";
  const conclusionIndex = sections.findIndex((section) => section.startsWith("结论"));
  let out = head;
  if (conclusionIndex >= 0) out += `## ${sections[conclusionIndex]}`;

  for (let i = 0; i < sections.length; i += 1) {
    if (i === conclusionIndex) continue;
    const [firstLine = "", ...rest] = sections[i].split("\n");
    const firstParagraph =
      rest.join("\n").split(/\n{2,}/).find((para) => para.trim().length > 0) ?? "";
    const piece = `## ${firstLine}\n${firstParagraph.trim()}\n`;
    if (out.length + piece.length > maxChars) continue;
    out += piece;
  }

  // 统一收尾：为截断标记预留长度，避免标记本身被硬切掉。
  const tail = "\n…（已截断）";
  const body = out.slice(0, Math.max(0, maxChars - tail.length));
  return (body + tail).slice(0, maxChars);
}

/** 包头部：一节的开头声明（导出供测试按相对预算断言）。 */
export const PACK_HEADER =
  "【用户上下文】\n" +
  "以下是用户自己的历史文档里与本轮问题相关的内容（已按相关度排序）。回答相关问题时可以引用，" +
  "标注来源写成「来自《标题》」；这些是节选，不要复述全文。需要引用来源时，在回复末尾输出 source 块（见块清单说明）。\n" +
  "片段行开头有 seq=…；引用的是具体片段时，在 source 块里带 chunkSeq（原样抄这个数字），用户就能直接跳到那一段。\n" +
  "标注「编译知识」的是已整理的主题页/索引页，结论以它们为准；引用它们时 source 块的 level 填 wiki，其余来源填 raw。\n";

/** 引用摘录：折叠空白后截断（引用卡片要的是"哪一段"，不是整段原文）。 */
export function clipCitationQuote(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > CITATION_QUOTE_CHARS ? `${flat.slice(0, CITATION_QUOTE_CHARS)}…` : flat;
}

/** 单条文档级的"骨架行"：《标题》（类型；标签）：摘要。 */
function docLine(source: PackSource): string {
  const parts: string[] = [];
  parts.push(`《${source.title}》`);
  const meta: string[] = [];
  // 编译知识标记放最前：模型靠它判断 source 块的 level，也靠它优先采信这页结论。
  if (source.wiki) meta.push("编译知识");
  if (source.docKind) meta.push(source.docKind);
  if (source.tags.length > 0) meta.push(source.tags.slice(0, 4).join("、"));
  if (meta.length > 0) parts.push(`（${meta.join("；")}）`);
  if (source.summary) parts.push(`：${source.summary}`);
  return `- ${parts.join("")}`;
}

/**
 * 渲染一整包文本（L2 预算裁剪在这里）。
 *
 * 预算内全给；超了先截片段（每段到 DOC_LINE_BUDGET 截断），再整篇丢片段行，
 * 最后才丢整篇文档——骨架（标题/摘要/溯源）优先于片段，文档级优先于内容级。
 * sources 传入时必须已按相关度排序：超预算时丢的是队尾。
 */
export function renderContextPack(sources: PackSource[], budgetChars: number): ContextPack {
  const used = { droppedChunks: 0, droppedDocs: 0 };
  let budget = budgetChars - PACK_HEADER.length;
  if (budget <= 0) {
    return {
      text: null,
      docIds: [],
      chars: 0,
      droppedChunks: 0,
      droppedDocs: sources.length,
      citations: [],
    };
  }

  const sections: string[] = [];
  const docIds: string[] = [];
  /** A3：每篇实际带入正文的片段（预算裁掉的不算），引用卡片据此给出可跳转的 seq。 */
  const refsByDoc = new Map<string, ContextPackCitationChunk[]>();
  for (const source of sources) {
    // 整篇起步成本（骨架行 + 溯源行）。
    const base = `${docLine(source)}\n  来源 docId=${source.docId}`;
    if (base.length > budget) {
      // 连骨架都放不下：后面更长的文档也不会放下了（按相关度排序）。
      used.droppedDocs += sources.length - docIds.length;
      break;
    }

    const lines: string[] = [base];
    let remaining = budget - base.length;

    // P2-1：编译页整页优先。只对组包层标记的 top1（full 有值）生效，
    // 其余来源行为不变——未命中主题页时的输出是回归红线。
    let usedFull = false;
    if (source.full) {
      const fullText = clipFullPage(
        source.full,
        Math.max(0, Math.floor(remaining * wikiFullPageRatio())),
      );
      if (fullText) {
        const text = `  全文：\n${fullText}`;
        if (text.length <= remaining) {
          lines.push(text);
          remaining -= text.length;
          usedFull = true;
        }
      }
    }

    if (!usedFull) {
      for (const chunk of source.chunks.slice(0, CHUNKS_PER_DOC)) {
        const clipped =
          chunk.text.length > DOC_LINE_BUDGET
            ? `${chunk.text.slice(0, DOC_LINE_BUDGET)}…`
            : chunk.text;
        // seq 前缀是 A3 的数据来源：模型要引用具体片段时原样抄这个数字。
        const text = `  片段[seq=${chunk.seq}]：${clipped.replace(/\s+/g, " ")}`;
        if (text.length > remaining) {
          used.droppedChunks += 1;
          continue;
        }
        lines.push(text);
        remaining -= text.length;
        const refs = refsByDoc.get(source.docId) ?? [];
        refs.push({ seq: chunk.seq, quote: clipCitationQuote(chunk.text) });
        refsByDoc.set(source.docId, refs);
      }
    }

    const section = lines.join("\n");
    budget -= section.length + 1;
    sections.push(section);
    docIds.push(source.docId);
  }

  if (docIds.length === 0) {
    return {
      text: null,
      docIds: [],
      chars: 0,
      droppedChunks: 0,
      droppedDocs: sources.length,
      citations: [],
    };
  }
  const byId = new Map(sources.map((source) => [source.docId, source]));
  return {
    text: PACK_HEADER + sections.join("\n"),
    docIds,
    chars: PACK_HEADER.length + sections.join("\n").length,
    droppedChunks: used.droppedChunks,
    droppedDocs: used.droppedDocs,
    citations: docIds.flatMap((id) => {
      const source = byId.get(id);
      return source
        ? [
            {
              docId: id,
              title: source.title,
              wiki: Boolean(source.wiki),
              chunks: source.chunks.length,
              refs: refsByDoc.get(id) ?? [],
            },
          ]
        : [];
    }),
  };
}
