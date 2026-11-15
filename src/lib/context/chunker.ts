import { createHash } from "node:crypto";

import { parseBlocks, type ParsedBlock } from "@/lib/chat/blocks-parser";

/**
 * 文档切片器（docs/上下文系统设计.md §3.3）。
 *
 * 块围栏天然就是 RAG 的分块结果——**切分不需要重新发明**：
 *   一个 chunk = 一个结构化块（chart / table / form / scene3d 整块算一个）
 *              + 相邻普通段落合并到预算内（超长段落再按空行切）。
 *
 * 确定性：同一段 content 永远产出同一组 chunk（seq / text / textHash 稳定），
 * 这是"重建式重写 + textHash 增量嵌入"成立的前提——不追求字节级最优分割，
 * 只追求稳定。调阈值会改变全部 hash，等于全量重嵌入，所以**别轻易调**。
 *
 * 纯函数、零 IO，verify 直接可测。
 */

/** 合并预算（字符）：≈ 512 token 的中英混合文本量级。 */
const MERGE_BUDGET_CHARS = 1600;

export interface RawChunk {
  seq: number;
  /** 块围栏 kind；纯文本段落为 "text"。 */
  kind: string;
  text: string;
  /** sha1(text) 前 16 位——重嵌入判据（§3.3：哈希相同复用旧向量）。 */
  textHash: string;
}

/** 组装中间形态：seq 在最后统一编号（切分顺序即 seq）。 */
interface DraftChunk {
  kind: string;
  text: string;
  textHash: string;
}

function hashText(text: string): string {
  return createHash("sha1").update(text, "utf8").digest("hex").slice(0, 16);
}

/** 宽松取字段：块的 payload 形状由各 BlockSchema 保证，这里只做防御性读取。 */
function pick(block: ParsedBlock, key: string): unknown {
  return (block as unknown as Record<string, unknown>)[key];
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/**
 * 块的纯文本化（§3.3）：表格 → 行文本，图表 → 标题+数据描述，其余取可读字段。
 * 目的是给 embedding 模型喂"人能读懂的话"，JSON 噪声越少向量越准。
 */
export function blockToText(block: ParsedBlock): string {
  switch (block.kind) {
    case "markdown":
      return block.source.trim();

    case "table": {
      // 列名一行 + 每行数据一行：embedding 看到的就是一张平铺的表。
      // 注意 TablePayloadSchema 的数据键是 data（与 chart 同型），不是 rows。
      const columns = asStringArray(pick(block, "columns"));
      const rows = Array.isArray(pick(block, "data")) ? (pick(block, "data") as unknown[]) : [];
      const lines = columns.length > 0 ? [columns.join(" | ")] : [];
      for (const row of rows) {
        if (Array.isArray(row)) {
          lines.push(row.map((cell) => String(cell ?? "")).join(" | "));
        } else if (row && typeof row === "object") {
          lines.push(
            columns
              .map((col) => `${col}: ${String((row as Record<string, unknown>)[col] ?? "")}`)
              .join("；"),
          );
        }
      }
      return lines.join("\n");
    }

    case "chart": {
      // 图表 embedding 拿不到像素，喂"标题 + 轴 + 数据点"的描述。
      const parts: string[] = [];
      const title = asString(pick(block, "title"));
      if (title) parts.push(`图表：${title}`);
      const xKey = asString(pick(block, "xKey"));
      const yKeys = asStringArray(pick(block, "yKeys"));
      if (xKey) parts.push(`横轴 ${xKey}`);
      if (yKeys.length > 0) parts.push(`纵轴 ${yKeys.join("、")}`);
      const data = Array.isArray(pick(block, "data")) ? (pick(block, "data") as unknown[]) : [];
      for (const point of data) {
        if (point && typeof point === "object") {
          const entry = Object.entries(point as Record<string, unknown>)
            .map(([k, v]) => `${k}=${String(v)}`)
            .join(" ");
          parts.push(entry);
        }
      }
      return parts.join("\n");
    }

    case "canvas": {
      // 只保留 text 指令与画布尺寸描述，坐标噪声对语义无贡献。
      const width = pick(block, "width");
      const height = pick(block, "height");
      const parts = [`画布 ${width}x${height}`];
      const ops = Array.isArray(pick(block, "ops")) ? (pick(block, "ops") as unknown[]) : [];
      for (const op of ops) {
        const text = asString((op as Record<string, unknown> | null)?.text);
        if (text) parts.push(text);
      }
      return parts.join("\n");
    }

    case "form": {
      // 表单 → 字段清单：字段名 + 标签。
      const fields = Array.isArray(pick(block, "fields")) ? (pick(block, "fields") as unknown[]) : [];
      const parts: string[] = [];
      for (const field of fields) {
        if (!field || typeof field !== "object") continue;
        const record = field as Record<string, unknown>;
        parts.push(`${asString(record.name)}（${asString(record.label)}）`.replace(/（）$/, ""));
      }
      return parts.join("\n");
    }

    case "component":
    case "artifact": {
      // 组件 / 工件块：语义在 blockKind + props 的值里。props 的键序来自
      // JSON.parse 的源序（同内容同序），确定性成立。
      const blockKind = asString(pick(block, "blockKind"));
      const props = pick(block, "payload") ?? pick(block, "props") ?? {};
      const flattened = flattenValues(props);
      return [`组件 ${blockKind}`.trimEnd(), flattened].filter(Boolean).join("\n");
    }

    case "source": {
      // 引用来源块（P2 §5.3）：一行声明，给 embedding 的只有标题——docId 是
      // 无语义噪声，不喂。存成文档后这个块没有检索价值，一行足够。
      const title = asString(pick(block, "title"));
      return title ? `引用来源：《${title}》` : "";
    }

    case "scene3d": {
      const parts: string[] = [];
      const name = asString(pick(block, "name"));
      const description = asString(pick(block, "description"));
      if (name) parts.push(`3D 场景：${name}`);
      if (description) parts.push(description);
      const objects = Array.isArray(pick(block, "objects")) ? (pick(block, "objects") as unknown[]) : [];
      for (const object of objects) {
        if (!object || typeof object !== "object") continue;
        const record = object as Record<string, unknown>;
        const shape = asString(record.shape);
        const label = asString(record.label);
        if (shape || label) parts.push(`${shape} ${label}`.trim());
      }
      return parts.join("\n");
    }

    default:
      return "";
  }
}

/** props / payload 的浅层值抽取：只要标量与一层嵌套的标量，防 JSON 大括号污染向量。 */
function flattenValues(value: unknown, depth = 0): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (depth >= 2) return "";
  if (Array.isArray(value)) return value.map((v) => flattenValues(v, depth + 1)).filter(Boolean).join("；");
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>)
      .map((v) => flattenValues(v, depth + 1))
      .filter(Boolean)
      .join("；");
  }
  return "";
}

/** 按空行把超长文本切成段（合并器的基础单元）。 */
function splitParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function chunkDocument(content: string): RawChunk[] {
  const blocks = parseBlocks(content).filter((b) => b.kind !== "pending");

  /** 组装单元：kind = "text" 的段落池 vs 结构化块（整块独立）。 */
  const units: Array<{ kind: string; text: string; standalone: boolean }> = [];
  for (const block of blocks) {
    const text = blockToText(block);
    if (!text) continue;
    // 结构化块信息密度高、语义独立，不与段落混编（§3.3：整块算一个）。
    units.push({ kind: block.kind, text, standalone: block.kind !== "markdown" });
  }

  const chunks: DraftChunk[] = [];
  /** 相邻普通段落的合并缓冲（§3.3：相邻段落合并到 ≤ 预算）。 */
  let buffer: string[] = [];
  let bufferLength = 0;

  const flushBuffer = () => {
    if (buffer.length === 0) return;
    const text = buffer.join("\n\n");
    chunks.push({ kind: "text", text, textHash: hashText(text) });
    buffer = [];
    bufferLength = 0;
  };

  for (const unit of units) {
    if (!unit.standalone) {
      // markdown 段落：超预算的单段先按空行切开，再逐段进缓冲。
      for (const paragraph of splitParagraphs(unit.text)) {
        if (paragraph.length > MERGE_BUDGET_CHARS) {
          // 单段仍超预算（无空行的长文）：硬切，避免一个 chunk 无限大。
          // 硬切点固定 → 确定性成立。
          for (let i = 0; i < paragraph.length; i += MERGE_BUDGET_CHARS) {
            flushBuffer();
            const piece = paragraph.slice(i, i + MERGE_BUDGET_CHARS);
            chunks.push({ kind: "text", text: piece, textHash: hashText(piece) });
          }
          continue;
        }
        if (bufferLength + paragraph.length > MERGE_BUDGET_CHARS && buffer.length > 0) {
          flushBuffer();
        }
        buffer.push(paragraph);
        bufferLength += paragraph.length;
      }
      continue;
    }

    flushBuffer();
    chunks.push({ kind: unit.kind, text: unit.text, textHash: hashText(unit.text) });
  }
  flushBuffer();

  return chunks.map((chunk, seq) => ({ ...chunk, seq }));
}

/** chunk 的纯文本化入口，回填 / 写入点共用（保证与 chunkDocument 同一实现）。 */
export function hashChunkText(text: string): string {
  return hashText(text);
}
