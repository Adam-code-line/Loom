/**
 * 一次性回填 `Document` 的语义字段（summary / aiTags / docKind，P0）。
 *
 * 为什么需要它：语义字段是后加的，历史文档全是空值——
 * 不跑这一遍，混合检索（P1）上线时老文档没有语义可检索，
 * 阅读页也没有摘要可看。
 *
 * 幂等：哈希判据（`semanticsHash` 与 content 一致就跳过）+ 人工字段不覆盖，
 * 可以重复执行。用法：`npx tsx scripts/backfill-doc-semantics.ts`
 *
 * 前置：至少一个可用的 LLM（`.env.local` 里的 key），
 * 或 `CONTEXT_SEMANTICS_MODEL=providerId/modelId` 显式指定模型。
 */
import { PrismaClient } from "@prisma/client";

import { registerBuiltinProviders } from "../src/lib/llm/providers";
import { runSemantics } from "../src/lib/context/semantics";

const prisma = new PrismaClient();

async function main() {
  registerBuiltinProviders();

  const rows = await prisma.document.findMany({
    where: { inbox: false },
    select: {
      id: true,
      title: true,
      semanticsHash: true,
      summaryManual: true,
      aiTagsManual: true,
      docKindManual: true,
    },
    orderBy: { updatedAt: "desc" },
  });

  // 只挑"需要跑"的：哈希不一致（没生成过 / 内容后来变了）且不是全部字段人工接管。
  const targets = rows.filter(
    (row) => !(row.summaryManual && row.aiTagsManual && row.docKindManual),
  );

  console.log(`[loom] 语义字段回填：共 ${rows.length} 份文档，待处理 ${targets.length} 份`);
  let ok = 0;
  let fail = 0;
  for (const row of targets) {
    try {
      const generated = await runSemantics(row.id);
      if (generated) ok += 1;
      else fail += 1; // skipped / no_model / invalid_output，原因都在 context.summary 事件里
    } catch (e) {
      fail += 1;
      console.error(`[loom] ${row.id} 失败：${(e as Error).message}`);
    }
    // 轻微间隔，避免把网关打满。
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  console.log(`[loom] 语义字段回填完成：生成 ${ok} 份，跳过/失败 ${fail} 份`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
