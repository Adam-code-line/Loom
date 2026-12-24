/**
 * 检索评测脚本（A1）：连真实库跑黄金集，输出 recall@K / MRR / 命中率 / 空结果率。
 *
 *   pnpm eval:retrieval                  # 默认 K=10，自动取文档最多的 owner
 *   pnpm eval:retrieval -- --owner=<id>  # 指定 owner
 *   pnpm eval:retrieval -- --k=5         # 改 K
 *   pnpm eval:retrieval -- --rerank      # 强制打开 A2 重排（等价 LOOM_RERANK=1）
 *   pnpm eval:retrieval -- --save        # 额外写一份基线快照，用于改动前后对比
 *
 * 为什么不进 verify：它连库、调 embedding，属于"涉及数据库操作的验收"，
 * 按项目的测试边界约定放在 scripts/（纯算分与锚解析已在 verify/retrieval-eval.test.ts 锁住）。
 *
 * 指标口径见 `src/lib/retrieval/metrics.ts`；黄金集与解析见 `src/lib/retrieval/golden.ts`。
 * 黄金集自身是"弱基线"（按标题拟写），只能防回归——真实问法请替换
 * `verify/fixtures/retrieval-golden.input.ts`。
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { embeddingAvailable } from "../src/lib/context/embedding";
import { prisma } from "../src/lib/db";
import { docVisibleWhere, loadVisibility } from "../src/lib/documents/access";
import { rerankEnabled, searchDocumentIds } from "../src/lib/retrieval";
import { resolveGoldenCases } from "../src/lib/retrieval/golden";
import {
  DEFAULT_EVAL_K,
  evaluateCase,
  formatRate,
  summarizeEval,
  type CaseResult,
} from "../src/lib/retrieval/metrics";
import { RETRIEVAL_GOLDEN } from "../verify/fixtures/retrieval-golden.input";

// 脚本独立进程：先 .env 再 .env.local（与 Next 的优先级一致），
// 否则 embedding 配置读不到会静默退化成"只测词法路"。
for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    /* 缺文件不算错误 */
  }
}

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

const hasFlag = (name: string) => process.argv.includes(`--${name}`);

/** 没指定 owner 时取"正式文档最多的用户"——评测跑在真实库上，得有内容可搜。 */
async function pickOwner(): Promise<string> {
  const grouped = await prisma.document.groupBy({
    by: ["ownerId"],
    where: { inbox: false },
    _count: true,
  });
  if (grouped.length === 0) {
    throw new Error("库里没有正式文档：先入库几篇文档，再跑 pnpm eval:retrieval");
  }
  grouped.sort((a, b) => b._count - a._count);
  return grouped[0].ownerId;
}

function printCase(result: CaseResult, titles: Map<string, string>): void {
  const mark = result.hit ? "命中" : "未中";
  const head = `${mark} | recall ${formatRate(result.recall)} | RR ${result.rr.toFixed(2)} | ${result.query}`;
  console.log(head);
  if (!result.hit) {
    const top = result.ranked.slice(0, 3).map((id) => `《${titles.get(id) ?? id}》`);
    console.log(`     前 3 条：${top.length > 0 ? top.join(" ") : "（空结果）"}`);
  }
}

async function main(): Promise<void> {
  // A2 重排默认关；评测要证明"开比关好"必须能强制打开（也可直接设 LOOM_RERANK=1）。
  if (hasFlag("rerank")) process.env.LOOM_RERANK = "1";

  const rawK = Number(argValue("k") ?? DEFAULT_EVAL_K);
  if (!Number.isFinite(rawK) || rawK <= 0) throw new Error(`--k 必须是正整数，收到：${argValue("k")}`);
  const k = Math.floor(rawK);

  const ownerId = argValue("owner") ?? (await pickOwner());
  const vis = await loadVisibility(ownerId);

  const docs = await prisma.document.findMany({
    where: { inbox: false, ...docVisibleWhere(vis) },
    select: { id: true, title: true },
  });
  const titles = new Map(docs.map((doc) => [doc.id, doc.title]));

  console.log("");
  console.log(`库内可见文档  ${docs.length} 篇`);
  console.log(`owner         ${ownerId.slice(0, 6)}…（可用 --owner 指定）`);
  console.log(`向量路        ${embeddingAvailable() ? "可用（混合检索）" : "不可用 —— 本次只测词法路，指标不代表线上"}`);
  console.log(
    `重排          ${
      rerankEnabled()
        ? `开（模型 ${process.env.RETRIEVAL_RERANK_MODEL ?? "未配置 → 跳过"}）`
        : "关（--rerank 可强制打开）"
    }`,
  );
  console.log(`黄金集        ${RETRIEVAL_GOLDEN.length} 条，K=${k}`);
  console.log("");

  const resolution = resolveGoldenCases(RETRIEVAL_GOLDEN, docs);
  if (resolution.missingAnchors.length > 0) {
    console.log("⚠ 以下标题锚在当前库中找不到（通常是文档被改名/删除，请更新黄金集）：");
    for (const anchor of resolution.missingAnchors) console.log(`  - ${anchor}`);
    console.log("");
  }
  if (resolution.unscoreable.length > 0) {
    console.log(`⚠ ${resolution.unscoreable.length} 条用例因锚全部失效而跳过评分：`);
    for (const query of resolution.unscoreable) console.log(`  - ${query}`);
    console.log("");
  }

  const results: CaseResult[] = [];
  for (const item of resolution.cases) {
    if (item.expected.length === 0) continue;
    const search = await searchDocumentIds(
      item.query,
      { visibility: vis, inbox: false },
      { skip: 0, take: k, sort: "relevance" },
    );
    const result = evaluateCase({ query: item.query, expected: item.expected }, search.ids, k);
    if (!result) continue;
    results.push(result);
    printCase(result, titles);
  }

  const summary = summarizeEval(results, k);
  console.log("");
  if (!summary) {
    console.log("没有可评分的用例：先修黄金集的标题锚。");
    process.exitCode = 1;
    return;
  }

  console.log("—— 汇总 ——");
  console.log(`评分用例  ${summary.cases} / ${RETRIEVAL_GOLDEN.length}`);
  console.log(`recall@${k}  ${formatRate(summary.recall)}`);
  console.log(`命中率     ${formatRate(summary.hitRate)}`);
  console.log(`MRR        ${summary.mrr.toFixed(3)}`);
  console.log(`空结果率   ${formatRate(summary.emptyRate)}`);
  if (summary.misses.length > 0) {
    console.log(`未命中     ${summary.misses.length} 条：`);
    for (const query of summary.misses) console.log(`  - ${query}`);
  }

  if (hasFlag("save")) {
    const outPath = join(process.cwd(), "verify", "fixtures", "retrieval-baseline.json");
    const payload = {
      generatedAt: new Date().toISOString(),
      k,
      embedding: embeddingAvailable() ? "hybrid" : "lexical-only",
      rerank: rerankEnabled(),
      library: { docs: docs.length },
      summary,
      cases: results,
    };
    writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    console.log("");
    console.log(`基线已写入  ${outPath}`);
  }
}

main()
  .catch((error) => {
    console.error("ERR:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
