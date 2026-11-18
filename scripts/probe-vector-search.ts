/**
 * P1 端到端探针（一次性验证工具，非回归测试）：
 * 嵌入一条查询 → 走项目里的 searchChunkVectors（pgvector 主路）→ 打印命中。
 * 用法：$env:CUSTOM_OPENAI_EMBEDDING_URL/...; npx tsx scripts/probe-vector-search.ts "查询词"
 */
import { prisma } from "../src/lib/db";
import { embedText } from "../src/lib/context/embedding";
import { searchChunkVectors } from "../src/lib/context/vector-store";

async function main() {
  const query = process.argv[2] ?? "系统如何把对话沉淀成可复用的知识";
  const ownerId = process.argv[3];
  if (!ownerId) {
    const first = await prisma.user.findFirst({ select: { id: true } });
    if (!first) throw new Error("库里没有用户");
    process.argv[3] = first.id;
  }
  const vector = await embedText(query);
  console.log(`查询：「${query}」  dim=${vector.length}`);
  const hits = await searchChunkVectors(
    vector,
    { userId: process.argv[3] ?? ownerId, teamIds: [] },
    3,
  );
  for (const hit of hits) {
    console.log(`  score=${hit.score.toFixed(4)}  kind=${hit.kind}  ${hit.text.slice(0, 50).replace(/\n/g, " ")}`);
  }
  if (hits.length === 0) console.log("  （无命中——检查向量是否已回填）");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
