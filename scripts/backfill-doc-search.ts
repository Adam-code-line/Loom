/**
 * 一次性回填 `Document.searchText`（P2）。
 *
 * 为什么需要它：检索列是后加的，历史文档的 searchText 都是空串——
 * 不跑这一遍，上线当天所有老文档都搜不到，看起来像"搜索坏了"。
 *
 * 幂等：只更新"算出来与库里不同"的行，可以重复执行。
 * 用法：`npx tsx scripts/backfill-doc-search.ts`
 */
import { PrismaClient } from "@prisma/client";

import { buildSearchText } from "../src/lib/search/tokenize";

const prisma = new PrismaClient();

function parseTags(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

async function main() {
  const rows = await prisma.document.findMany({
    select: { id: true, title: true, content: true, tags: true, searchText: true },
  });

  let changed = 0;
  for (const row of rows) {
    const next = buildSearchText({
      title: row.title,
      content: row.content,
      tags: parseTags(row.tags),
    });
    if (next === row.searchText) continue;
    await prisma.document.update({ where: { id: row.id }, data: { searchText: next } });
    changed += 1;
  }

  console.log(`[loom] searchText 回填：检查 ${rows.length} 份，更新 ${changed} 份`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
