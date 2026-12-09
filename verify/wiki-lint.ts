/**
 * 文档体检脚本（智库实施方案 P2，LINT 先事件留痕的拍板）：
 *
 *   npx tsx verify/wiki-lint.ts
 *
 * 只读 + 打 wiki.lint 事件 + 控制台报告，**不自动改任何数据**——体检是
 * "告诉人哪里病了"，治不治、怎么治由人决定（防幻觉沉淀的同一思路）。
 *
 * 查十类问题（判据见 src/lib/wiki/lint.ts）：
 *   孤儿、语义缺失、引用失效、幽灵双链、空壳/重复主题页、缺失互链、
 *   疑似矛盾、索引页人工编辑、主题页结构缺失。体检视图（文档区入口）随 P3，
 *   先用本报告。
 *
 * 事件只打 summary 一条（issues 细节进控制台；要 per-issue 再拆，别现在做）。
 */

import { prisma } from "../src/lib/db";
import { installSink, logEvent } from "../src/lib/observability";
import { createPinoSink } from "../src/lib/observability-pino";
import { lintWiki } from "../src/lib/wiki/lint";
import type { LintDocInput } from "../src/lib/wiki/lint";

// 脚本独立进程，门面层的 sink 没人装：这里显式装一个 pino sink。与
// instrumentation 的 pinoSinkFromEnv 有两处刻意不同——
//   ① level 用 debug：服务端默认 info 是"正常路径不落盘"的生产语义，而体检
//      脚本的 wiki.lint 事件本身就是这次运行的主产物，必须留痕；
//   ② sync: true：短命进程退出时 pino 的缓冲区还没刷，异步写会把事件整条丢掉。
// LOOM_LOG=0 仍尊重关闭意图。
if (process.env.LOOM_LOG !== "0") {
  installSink(createPinoSink({ level: "debug", file: process.env.LOOM_LOG_FILE, sync: true }));
}

const KIND_LABELS: Record<string, string> = {
  orphan: "孤儿",
  semantic: "语义缺失",
  dangling_source: "引用失效",
  ghost_link: "幽灵双链",
  empty_topic: "空壳主题页",
  duplicate_topic: "重复主题页",
  missing_link: "缺失互链",
  conflict_suspect: "疑似矛盾",
  index_manual: "索引页人工编辑",
  page_schema: "主题页结构缺失",
};

const KIND_ORDER = [
  "orphan",
  "semantic",
  "dangling_source",
  "ghost_link",
  "empty_topic",
  "duplicate_topic",
  "missing_link",
  "conflict_suspect",
  "index_manual",
  "page_schema",
] as const;

/** docEmbedding 列（JSON 字符串）安全解析。 */
function parseEmbedding(raw: string | null): number[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((x) => typeof x === "number")
      ? (parsed as number[])
      : null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const [docs, shares, ghostLinks] = await Promise.all([
    prisma.document.findMany({
      select: {
        id: true,
        title: true,
        ownerId: true,
        inbox: true,
        docKind: true,
        tags: true,
        aiTags: true,
        sourceConversationId: true,
        sourceMessageIds: true,
        sourceDocIds: true,
        semanticsStatus: true,
        semanticsHash: true,
        derivedHash: true,
        content: true,
        shareId: true,
        publishedAt: true,
        docEmbedding: true,
      },
    }),
    // 共享授权是独立表（阶段五 P0）：一次拉全量 documentId 就够判"有没有人共享过"。
    prisma.documentShare.findMany({ select: { documentId: true } }),
    // 幽灵双链（A2）：未解析的出链，按来源文档分组。
    prisma.documentLink.findMany({
      where: { resolved: false },
      select: { sourceId: true, targetTitle: true },
    }),
  ]);

  const sharedIds = new Set<string>(shares.map((s) => s.documentId));
  const existingIds = new Set<string>(docs.map((d) => d.id));
  const ghostByDoc = new Map<string, string[]>();
  for (const link of ghostLinks) {
    const list = ghostByDoc.get(link.sourceId) ?? [];
    list.push(link.targetTitle);
    ghostByDoc.set(link.sourceId, list);
  }

  const inputs: LintDocInput[] = docs.map((d) => ({
    id: d.id,
    title: d.title,
    ownerId: d.ownerId,
    inbox: d.inbox,
    docKind: d.docKind,
    tags: JSON.parse(d.tags) as string[],
    aiTags: JSON.parse(d.aiTags ?? "[]") as string[],
    sourceConversationId: d.sourceConversationId,
    sourceMessageIds: JSON.parse(d.sourceMessageIds) as string[],
    shared: Boolean(d.shareId && d.publishedAt) || sharedIds.has(d.id),
    semanticsStatus: d.semanticsStatus,
    semanticsHash: d.semanticsHash,
    derivedHash: d.derivedHash,
    content: d.content,
    sourceDocIds: JSON.parse(d.sourceDocIds ?? "[]") as string[],
    ghostLinkTitles: ghostByDoc.get(d.id) ?? [],
    docEmbedding: parseEmbedding(d.docEmbedding),
  }));

  const report = lintWiki(inputs, existingIds);

  // summary 事件：跨次运行可对比趋势（这是"事件留痕"这一拍板的主产物）。
  const counts = {
    orphan: report.issues.filter((i) => i.kind === "orphan").length,
    semantic: report.issues.filter((i) => i.kind === "semantic").length,
    dangling_source: report.issues.filter((i) => i.kind === "dangling_source").length,
    ghost_link: report.issues.filter((i) => i.kind === "ghost_link").length,
    empty_topic: report.issues.filter((i) => i.kind === "empty_topic").length,
    duplicate_topic: report.issues.filter((i) => i.kind === "duplicate_topic").length,
    missing_link: report.issues.filter((i) => i.kind === "missing_link").length,
    conflict_suspect: report.issues.filter((i) => i.kind === "conflict_suspect").length,
    index_manual: report.issues.filter((i) => i.kind === "index_manual").length,
    page_schema: report.issues.filter((i) => i.kind === "page_schema").length,
  };
  logEvent("wiki.lint", { checked: report.checked, ...counts });

  // 控制台报告（emit-stats 风格：一眼看到总量，再按类细看）。
  console.log(`\n文档体检：共 ${report.checked} 份，问题 ${report.issues.length} 项`);
  console.log(
    `  孤儿 ${counts.orphan} ｜ 语义缺失 ${counts.semantic} ｜ 引用失效 ${counts.dangling_source}` +
      ` ｜ 幽灵双链 ${counts.ghost_link} ｜ 空壳主题 ${counts.empty_topic} ｜ 重复主题 ${counts.duplicate_topic}` +
      ` ｜ 缺失互链 ${counts.missing_link} ｜ 疑似矛盾 ${counts.conflict_suspect}` +
      ` ｜ 索引人工编辑 ${counts.index_manual} ｜ 主题页结构 ${counts.page_schema}\n`,
  );

  for (const kind of KIND_ORDER) {
    const issues = report.issues.filter((i) => i.kind === kind);
    if (issues.length === 0) continue;
    console.log(`── ${KIND_LABELS[kind]}（${issues.length}）──`);
    for (const issue of issues) {
      console.log(`  ${issue.title}（${issue.docId.slice(0, 8)}）`);
      for (const reason of issue.reasons) console.log(`    - ${reason}`);
    }
    console.log("");
  }

  if (report.issues.length === 0) {
    console.log("没有发现问题。（没有文档时也会走到这里——先去 /docs 建点什么）");
  }
}

main()
  .catch((err) => {
    console.error("体检脚本失败：", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
