/**
 * 一次性回填 `DocumentChunk`（块切分 + embedding，P1）与文档代表向量（§4.5）。
 *
 * 为什么需要它：切片与向量是后加的，历史文档没有 chunk 行——
 * 不跑这一遍，混合检索 / 相关文档对老文档全部无效。
 *
 * 幂等：先比对现有 chunk 的 textHash 集合与切分器输出——一致且向量齐
 * 就跳过；不一致才重建（`textHash` 相同的块复用旧向量，**不重调 embedding API**）。
 * 代表向量按 `docEmbeddingHash` 判据，同理。
 *
 * 前置：`CUSTOM_OPENAI_EMBEDDING_URL / MODEL / DIM`（如本机 Ollama：
 *   CUSTOM_OPENAI_EMBEDDING_URL=http://localhost:11434/v1
 *   CUSTOM_OPENAI_EMBEDDING_MODEL=bge-m3
 *   CUSTOM_OPENAI_EMBEDDING_DIM=1024）
 * 用法：`npx tsx scripts/backfill-doc-chunks.ts`
 */
import { Prisma, PrismaClient } from "@prisma/client";

import { chunkDocument } from "../src/lib/context/chunker";
import { ingestDocument } from "../src/lib/context/ingest";
import { embeddingAvailable } from "../src/lib/context/embedding";

const prisma = new PrismaClient();

async function main() {
  if (!embeddingAvailable()) {
    console.error(
      "[loom] embedding 未配置（CUSTOM_OPENAI_EMBEDDING_URL / MODEL / DIM）——" +
        "chunk 文本仍会入库，但没有向量，混合检索的向量路无效。先配好再跑。",
    );
  }

  const docs = await prisma.document.findMany({
    where: { inbox: false },
    select: { id: true, title: true, content: true },
    orderBy: { updatedAt: "desc" },
  });

  // 只挑"需要跑"的：现有 chunk 哈希集合与切分器输出一致且无缺向量的，跳过。
  const existing = await prisma.documentChunk.findMany({
    where: { documentId: { in: docs.map((d) => d.id) } },
    select: { documentId: true, textHash: true, embedding: true },
  });
  const byDoc = new Map<string, { hashes: Set<string>; missingVectors: number }>();
  for (const row of existing) {
    const entry = byDoc.get(row.documentId) ?? { hashes: new Set<string>(), missingVectors: 0 };
    entry.hashes.add(row.textHash);
    if (!row.embedding) entry.missingVectors += 1;
    byDoc.set(row.documentId, entry);
  }
  // pgvector 列缺失也算"待处理"（自愈：JSON 有向量但 vec 列没写上的历史残留）。
  const vecMissing = new Set<string>(
    (
      await prisma.$queryRaw<Array<{ documentId: string }>>(
        Prisma.sql`SELECT "documentId" FROM "DocumentChunk"
          WHERE "embedding" IS NOT NULL AND "embeddingVec" IS NULL`,
      )
    ).map((row) => row.documentId),
  );

  const targets: Array<{ id: string; title: string }> = [];
  for (const doc of docs) {
    const state = byDoc.get(doc.id);
    const expected = new Set(chunkDocument(doc.content).map((c) => c.textHash));
    const unchanged =
      !vecMissing.has(doc.id) &&
      state &&
      state.missingVectors === 0 &&
      state.hashes.size === expected.size &&
      [...expected].every((hash) => state.hashes.has(hash));
    if (!unchanged) targets.push({ id: doc.id, title: doc.title });
  }

  console.log(
    `[loom] 切片回填：共 ${docs.length} 份文档，待处理 ${targets.length} 份` +
      (embeddingAvailable() ? "" : "（embedding 未配置，只写文本不嵌向量）"),
  );
  let ok = 0;
  let fail = 0;
  for (const doc of targets) {
    try {
      await ingestDocument(doc.id);
      ok += 1;
    } catch (e) {
      fail += 1;
      console.error(`[loom] 「${doc.title}」失败：${(e as Error).message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  console.log(`[loom] 切片回填完成：成功 ${ok} 份，失败 ${fail} 份`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
