import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";
import { chunkDocument } from "./chunker";
import { embedTexts, embeddingAvailable, embeddingConfig, parseVectorJson } from "./embedding";
import { hashContent } from "./semantics";
import { stripInlineImages } from "@/lib/documents/images";
import { persistChunkVectors, persistDocVector } from "@/lib/retrieval";

/**
 * 文档入库管线（docs/03-文档系统与协作/上下文系统设计.md §3.3 / §4.5，P1）。
 *
 * 与语义生成（semantics.ts）共用同一套调度（scheduleSemantics 的定时器回调）：
 * content 变了 → 先跑语义字段（摘要落库）→ 再跑本文模块：
 *
 *   1. **chunk 重建**：切分器（确定性）产出新 chunk 集，删旧行写新行；
 *      `textHash` 相同的块**复用旧向量**——增量嵌入，只有变的块才调 API（§3.3）；
 *   2. **文档代表向量**：标题 + summary 的嵌入落 `docEmbedding`
 *      （`docEmbeddingHash` 判据，变了才重嵌）——"相关文档"推荐的数据源（§4.5）。
 *
 * embedding 未配置时：chunk 行照写（文本仍可做词法/展示用途），向量留空，
 * 打 `context.ingest` 事件记 no_model——配置生效后跑一次回填即可补上。
 */

export function buildDocRepText(title: string, summary: string): string {
  return summary ? `${title}\n${summary}` : title;
}

export async function ingestDocument(docId: string): Promise<void> {
  const doc = await prisma.document.findUnique({
    where: { id: docId },
    select: {
      id: true,
      title: true,
      content: true,
      inbox: true,
      summary: true,
      docEmbeddingHash: true,
    },
  });
  if (!doc) return;
  if (doc.inbox) return;

  const available = embeddingAvailable();

  // ---- 1. chunk 重建（删除式重写；旧向量按 textHash 复用）----
  // 切片只吃文字：内联图片的 base64 既没有语义，还会被当成正文送去嵌入。
  const chunks = chunkDocument(stripInlineImages(doc.content));
  const oldRows = await prisma.documentChunk.findMany({
    where: { documentId: docId },
    select: { textHash: true, embedding: true },
  });
  const oldVectors = new Map<string, number[]>();
  for (const row of oldRows) {
    const vector = parseVectorJson(row.embedding);
    if (vector) oldVectors.set(row.textHash, vector);
  }

  const needEmbedding: Array<{ seq: number; text: string }> = [];
  const prepared = chunks.map((chunk) => {
    const reused = oldVectors.get(chunk.textHash);
    if (!reused && available) needEmbedding.push({ seq: chunk.seq, text: chunk.text });
    return { ...chunk, vector: reused ?? null };
  });

  let embedded = 0;
  let embedOutcome = available ? "ok" : "no_model";
  if (available && needEmbedding.length > 0) {
    try {
      const vectors = await embedTexts(needEmbedding.map((c) => c.text));
      for (let i = 0; i < needEmbedding.length; i++) {
        const target = prepared.find((c) => c.seq === needEmbedding[i].seq);
        if (target) target.vector = vectors[i];
      }
      embedded = needEmbedding.length;
    } catch (e) {
      // 嵌入失败：chunk 文本照常落库（向量留空），事件留痕。
      embedOutcome = "embed_error";
      logEvent("context.ingest", {
        outcome: "embed_error",
        reason: (e as Error).message.slice(0, 160),
        chunks: chunks.length,
      });
    }
  }

  // 重建：删全部旧行 → 写新行（embedding JSON 随行带上）。
  await prisma.$transaction([
    prisma.documentChunk.deleteMany({ where: { documentId: docId } }),
    ...prepared.map((chunk) =>
      prisma.documentChunk.create({
        data: {
          documentId: docId,
          seq: chunk.seq,
          kind: chunk.kind,
          text: chunk.text,
          textHash: chunk.textHash,
          embedding: chunk.vector ? JSON.stringify(chunk.vector) : null,
        },
      }),
    ),
  ]);

  // pgvector 列（主路检索用）：JSON 落库后按行写 vec 列。
  // 自愈：只要本批有向量就同步（不止新嵌入的）——修"JSON 有向量但 vec 列缺失"
  // 的历史残留（如旧版本写入失败），代价只是几条幂等 UPDATE。
  if (prepared.some((c) => c.vector)) {
    const config = embeddingConfig();
    const written = await prisma.documentChunk.findMany({
      where: { documentId: docId, embedding: { not: null } },
      select: { id: true, embedding: true },
    });
    const rows = written
      .map((row) => ({ id: row.id, vector: parseVectorJson(row.embedding) }))
      .filter((row): row is { id: string; vector: number[] } => row.vector !== null);
    if (config && rows.length > 0) {
      await persistChunkVectors(rows, config).catch((e: Error) => {
        logEvent("context.ingest", { outcome: "vec_error", reason: e.message.slice(0, 160) });
      });
    }
  }

  // ---- 2. 文档代表向量（§4.5）----
  let repEmbedded = 0;
  if (available) {
    const repText = buildDocRepText(doc.title, doc.summary);
    const repHash = hashContent(repText);
    if (doc.docEmbeddingHash !== repHash) {
      try {
        const [vector] = await embedTexts([repText]);
        await persistDocVector(docId, vector, repHash);
        repEmbedded = 1;
      } catch (e) {
        logEvent("context.ingest", {
          outcome: "rep_error",
          reason: (e as Error).message.slice(0, 160),
        });
      }
    }
  }

  if (embedOutcome !== "embed_error") {
    logEvent("context.ingest", {
      outcome: embedded > 0 || repEmbedded > 0 ? "ok" : available ? "reused" : "no_model",
      chunks: chunks.length,
      embedded,
      reused: prepared.filter((c) => oldVectors.has(c.textHash)).length,
      repEmbedded,
    });
  }
}
