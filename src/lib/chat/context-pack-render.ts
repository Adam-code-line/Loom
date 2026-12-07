/**
 * 上下文包的纯渲染与裁剪（P2 §5.1 的 L2 闸门）。
 *
 * 独立成文件是为了 verify 可测：渲染是纯函数，而 context-pack.ts 还带着
 * prisma 与检索依赖——测试只测裁剪逻辑时不应拉进数据库。
 */

/** 一篇文档在包里的全部素材（元数据 + 命中片段）。 */
export interface PackSource {
  docId: string;
  title: string;
  docKind: string | null;
  tags: string[];
  summary: string | null;
  chunks: string[];
  /**
   * 编译知识标记（智库实施方案 任务 0.2）：true = 这篇是主题页/索引页
   * （docKind ∈ index/synthesis 的检索命中，组包时置顶）。缺省按原始文档处理。
   */
  wiki?: boolean;
}

/** 组包结果：text 为 null 表示什么都不注（L0 空 / 预算挤不出）。 */
export interface ContextPackCitation {
  docId: string;
  title: string;
  /** 是否编译知识（主题页/索引页）。 */
  wiki: boolean;
  /** 该篇实际带入的命中片段数（被预算裁掉后为 0）。 */
  chunks: number;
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
  citations?: ContextPackCitation[];
}

/** 文档级行（标题+类型+标签+摘要）的字符预算：超了也至少保骨架行。 */
export const DOC_LINE_BUDGET = 220;
/** 每篇最多带几段命中片段（与检索层的 CHUNKS_PER_DOC=2 对齐）。 */
export const CHUNKS_PER_DOC = 2;

/**
 * 包预算（字符）。`CONTEXT_PACK_MAX_CHARS` 可调；中文按 ≈2 字符/token 保守换算，
 * 默认 4500 字符 ≈ 3K token（§5.1 的"预算默认 ≤3K token，env 可调"）。
 */
export function contextPackBudgetChars(): number {
  const raw = Number(process.env.CONTEXT_PACK_MAX_CHARS);
  return Number.isFinite(raw) && raw > 200 ? raw : 4500;
}

/** 包头部：一节的开头声明（导出供测试按相对预算断言）。 */
export const PACK_HEADER =
  "【用户上下文】\n" +
  "以下是用户自己的历史文档里与本轮问题相关的内容（已按相关度排序）。回答相关问题时可以引用，" +
  "标注来源写成「来自《标题》」；这些是节选，不要复述全文。需要引用来源时，在回复末尾输出 source 块（见块清单说明）。\n" +
  "标注「编译知识」的是已整理的主题页/索引页，结论以它们为准；引用它们时 source 块的 level 填 wiki，其余来源填 raw。\n";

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
    return { text: null, docIds: [], chars: 0, droppedChunks: 0, droppedDocs: sources.length };
  }

  const sections: string[] = [];
  const docIds: string[] = [];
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
    for (const chunk of source.chunks.slice(0, CHUNKS_PER_DOC)) {
      const clipped =
        chunk.length > DOC_LINE_BUDGET ? `${chunk.slice(0, DOC_LINE_BUDGET)}…` : chunk;
      const text = `  片段：${clipped.replace(/\s+/g, " ")}`;
      if (text.length > remaining) {
        used.droppedChunks += 1;
        continue;
      }
      lines.push(text);
      remaining -= text.length;
    }

    const section = lines.join("\n");
    budget -= section.length + 1;
    sections.push(section);
    docIds.push(source.docId);
  }

  if (docIds.length === 0) {
    return { text: null, docIds: [], chars: 0, droppedChunks: 0, droppedDocs: sources.length };
  }
  return {
    text: PACK_HEADER + sections.join("\n"),
    docIds,
    chars: PACK_HEADER.length + sections.join("\n").length,
    droppedChunks: used.droppedChunks,
    droppedDocs: used.droppedDocs,
  };
}
