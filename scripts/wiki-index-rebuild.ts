/**
 * 索引页重建脚本（Wiki 能力补强 P1-1）：
 *
 *   npx tsx scripts/wiki-index-rebuild.ts            # 所有用户
 *   npx tsx scripts/wiki-index-rebuild.ts <ownerId>  # 只重建指定用户
 *
 * 默认尊重「人改即冻结」，不覆盖人工编辑过的索引页；加 --force 才强制重建。
 * 与 ensureIndexPage 同一套逻辑，脚本只负责遍历用户与打印结果。
 */

import { prisma } from "../src/lib/db";
import { ensureIndexPage } from "../src/lib/wiki/ensure-index";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const force = args.includes("--force");
  const ownerId = args.find((arg) => !arg.startsWith("--"));

  const owners = ownerId
    ? [{ id: ownerId }]
    : await prisma.user.findMany({ select: { id: true }, take: 200 });

  if (owners.length === 0) {
    console.log("没有用户，跳过。");
    return;
  }

  for (const owner of owners) {
    const result = await ensureIndexPage(owner.id, { force });
    console.log(`${owner.id.slice(0, 8)} → ${result.outcome}${result.docId ? `（${result.docId.slice(0, 8)}）` : ""}`);
  }
}

main()
  .catch((error) => {
    console.error("索引页重建失败：", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
