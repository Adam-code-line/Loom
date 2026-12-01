/**
 * 双链派生表回填（P3 上线一次性跑）：
 *
 *   npx tsx verify/wiki-links-backfill.ts
 *
 * DocumentLink 是写入点重算的派生表——本脚本上线前跑一次，让**存量**文档
 * 的 [[ ]]（AI 整理产物里可能已有）也进反链区与图谱。幂等：每篇全量替换，
 * 跑多少遍结果一致。只读写派生表，不改 content。
 */
import { prisma } from "../src/lib/db";
import { syncDocumentLinks } from "../src/lib/wiki/links-sync";
import { parseWikiLinks } from "../src/lib/wiki/wiki-links";

async function main() {
  const docs = await prisma.document.findMany({
    select: { id: true, ownerId: true, content: true },
    orderBy: { updatedAt: "asc" },
  });

  let withLinks = 0;
  let totalRefs = 0;
  let failed = 0;

  for (const doc of docs) {
    const refs = parseWikiLinks(doc.content);
    if (refs.length === 0) continue;
    withLinks += 1;
    totalRefs += refs.length;
    try {
      await syncDocumentLinks(doc.id, doc.ownerId, doc.content);
    } catch (e) {
      failed += 1;
      console.error(`FAIL ${doc.id}:`, e instanceof Error ? e.message : e);
    }
  }

  const resolved = await prisma.documentLink.count({ where: { resolved: true } });
  const ghosts = await prisma.documentLink.count({ where: { resolved: false } });

  console.log("=== [[双链]] 回填报告 ===");
  console.log(`扫描文档：${docs.length}`);
  console.log(`含 [[ ]] 的文档：${withLinks}（共 ${totalRefs} 个目标）`);
  console.log(`派生表：resolved ${resolved} 条 · ghost ${ghosts} 条`);
  if (failed > 0) console.log(`失败：${failed} 篇（见上方 FAIL 行，可重跑）`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
