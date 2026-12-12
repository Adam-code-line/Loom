/**
 * 文档标签统一口径（docs/03-文档系统与协作/文档标签自动采用与主题编译联动方案.md §3）的回归。
 *
 * 只测纯函数（不连库、不调 LLM）：
 *   - normalizeTag / normalizeTags / parseTags：写前归一、去重保序、坏 JSON 降级；
 *   - mergeAdoptedTags：只增不删、拒绝名单、总数上限；
 *   - reconcileManualTagEdit：人删 AI 标签进拒绝名单、人加回来就移出；
 *   - 上限常量的单一来源（agent 提案与语义生成共用一份）。
 */
import { check } from "./_harness";

import { MAX_DOC_TAGS, mergeTags, normalizeTag as agentNormalizeTag } from "../src/lib/agent/proposals";
import {
  AI_TAGS_MAX,
  DOC_TAGS_MAX,
  mergeAdoptedTags,
  normalizeTag,
  normalizeTags,
  parseTags,
  reconcileManualTagEdit,
  sameTagSet,
} from "../src/lib/documents/tags";

/* ------------------------------ 归一 ------------------------------ */

check(
  "normalizeTag：trim + 去前导 # + 小写",
  normalizeTag("  知识库 ") === "知识库" &&
    normalizeTag(" ABC ") === "abc" &&
    normalizeTag("#React") === "react" &&
    normalizeTag("  ##混合 ") === "混合" &&
    normalizeTag("   ") === "",
  "`#` 只是展示前缀：存的是标签本体，否则「#react」与「react」会变成两个标签",
);

check(
  "normalizeTags：归一 + 丢空 + 去重，且保留首次出现的顺序",
  JSON.stringify(normalizeTags(["B", " a ", "#b", "", "A", "a"])) === JSON.stringify(["b", "a"]),
  "顺序即展示顺序：排序会改写用户的排列",
);

check(
  "parseTags：JSON 字符串 / 数组 / null / 坏 JSON 都能降级",
  JSON.stringify(parseTags('["A","a"," #B "]')) === JSON.stringify(["a", "b"]) &&
    JSON.stringify(parseTags(["X", "x"])) === JSON.stringify(["x"]) &&
    parseTags(null).length === 0 &&
    parseTags("not json").length === 0,
  "标签列是 JSON 字符串（schema 约束 #2），读侧坏了不能抛错",
);

check(
  "sameTagSet：顺序 / 大小写 / 重复都不算差异",
  sameTagSet(["A", "b"], ["b", "a", "a"]) === true && sameTagSet(["a"], ["a", "b"]) === false,
);

/* --------------------------- 自动采用（只增不删） --------------------------- */

check(
  "mergeAdoptedTags：新标签追加到末尾，已有的不重复也不改写",
  (() => {
    const { tags, added } = mergeAdoptedTags(["写作"], ["写作", "素材", "#素材", "效率"]);
    return (
      JSON.stringify(tags) === JSON.stringify(["写作", "素材", "效率"]) &&
      JSON.stringify(added) === JSON.stringify(["素材", "效率"])
    );
  })(),
  "added 只含真正新增的标签——调用方据此决定要不要重跑主题归属",
);

check(
  "mergeAdoptedTags：命中拒绝名单的建议标签不采纳（人删过就是不要）",
  (() => {
    const { tags, added } = mergeAdoptedTags(["写作"], ["广告", "素材"], ["广告"]);
    return JSON.stringify(tags) === JSON.stringify(["写作", "素材"]) && added.length === 1;
  })(),
  "没有拒绝名单的话，下一轮生成会把用户删掉的标签加回来",
);

check(
  "mergeAdoptedTags：总数封顶 DOC_TAGS_MAX，超出部分丢弃",
  (() => {
    const current = Array.from({ length: DOC_TAGS_MAX - 1 }, (_, i) => `t${i}`);
    const { tags, added } = mergeAdoptedTags(current, ["新1", "新2", "新3"]);
    return tags.length === DOC_TAGS_MAX && JSON.stringify(added) === JSON.stringify(["新1"]);
  })(),
  "上限只能丢新标签，不能反过来删用户已有的",
);

check(
  "mergeAdoptedTags：已满时一个都不加，返回原样",
  (() => {
    const current = Array.from({ length: DOC_TAGS_MAX }, (_, i) => `t${i}`);
    const { tags, added } = mergeAdoptedTags(current, ["新"]);
    return tags.length === DOC_TAGS_MAX && added.length === 0;
  })(),
);

/* --------------------------- 人工编辑后对齐 --------------------------- */

check(
  "reconcile：人删掉 AI 建议过的标签 → 进拒绝名单",
  (() => {
    const out = reconcileManualTagEdit({
      current: ["写作", "素材"],
      next: ["写作"],
      aiTags: ["素材"],
      rejected: [],
    });
    return JSON.stringify(out.tags) === JSON.stringify(["写作"]) &&
      JSON.stringify(out.rejected) === JSON.stringify(["素材"]);
  })(),
  "只记 AI 建议过的：纯人工标签删了就删了，不该占拒绝名单",
);

check(
  "reconcile：人删掉纯人工标签 → 不进拒绝名单",
  (() => {
    const out = reconcileManualTagEdit({
      current: ["写作", "素材"],
      next: ["写作"],
      aiTags: ["别的"],
      rejected: ["广告"],
    });
    return JSON.stringify(out.rejected) === JSON.stringify(["广告"]);
  })(),
);

check(
  "reconcile：人重新加回拒绝名单里的标签 → 从拒绝名单移出（明确想要）",
  (() => {
    const out = reconcileManualTagEdit({
      current: ["写作"],
      next: ["写作", "广告"],
      aiTags: ["广告"],
      rejected: ["广告"],
    });
    return out.rejected.length === 0 && JSON.stringify(out.tags) === JSON.stringify(["写作", "广告"]);
  })(),
);

check(
  "reconcile：提交值归一 + 去重 + 封顶，拒绝名单同样归一",
  (() => {
    const next = ["#风格", "风格", "  ", ...Array.from({ length: DOC_TAGS_MAX + 5 }, (_, i) => `x${i}`)];
    const out = reconcileManualTagEdit({
      current: [],
      next,
      aiTags: [],
      rejected: [" #旧广告 "],
    });
    return (
      out.tags.length === DOC_TAGS_MAX &&
      out.tags[0] === "风格" &&
      JSON.stringify(out.rejected) === JSON.stringify(["旧广告"])
    );
  })(),
  "PATCH 收到的是整份 tags：不归一就会出现「#风格 / 风格」两条",
);

/* ------------------------------ 单一来源 ------------------------------ */

check(
  "上限常量单一来源：agent 提案的 MAX_DOC_TAGS 就是 DOC_TAGS_MAX",
  MAX_DOC_TAGS === DOC_TAGS_MAX,
  "两处各写 24 的话，改一处就会漂移",
);

check(
  "归一单一来源：agent 提案的 normalizeTag 与 documents/tags 同一实现",
  agentNormalizeTag("  ABC ") === normalizeTag("  ABC ") &&
    agentNormalizeTag("#Tag") === normalizeTag("#Tag"),
  "B5：标签归一只允许一份实现",
);

check(
  "AI 单次建议上限：与 SemanticsSchema 的 tags.max(8) 同口径",
  AI_TAGS_MAX === 8,
  "模型一次给太多标签会把有效标签灌爆；8 条是提示词与 schema 的共同约定",
);

check(
  "mergeAdoptedTags 与 proposals.mergeTags 对同一输入给出同一结果（新增语义一致）",
  (() => {
    const adopted = mergeAdoptedTags(["A"], ["b"]).tags;
    const merged = mergeTags(["A"], ["b"], []);
    return JSON.stringify(adopted) === JSON.stringify(merged);
  })(),
  "两处都是「现有 ∪ 新增，归一去重」，口径必须一致",
);

/* ------------------------------ 分层守卫 ------------------------------ */

// tags.ts 被客户端组件（TagEditor / DocSemanticsPanel）直接 import：
// 一旦它拖进 prisma，客户端 bundle 会带上数据库连接。
{
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const src = readFileSync(join(import.meta.dirname, "../src/lib/documents/tags.ts"), "utf8");
  check(
    "documents/tags.ts 保持纯函数：不 import prisma / db",
    !src.includes("@/lib/db") && !src.includes("@prisma/client"),
    "标签归一与合并会被客户端组件复用，不能拖进数据库依赖",
  );
}

// 后台自动采用标签必须不动 updatedAt（否则编辑器乐观锁 409）：
// 只能走 tags-write 的 raw UPDATE，不许用 prisma.document.update。
{
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const src = readFileSync(join(import.meta.dirname, "../src/lib/documents/tags-write.ts"), "utf8");
  check(
    "后台标签写走 raw UPDATE（不推进 updatedAt）",
    !src.includes("prisma.document.update") && src.includes("$executeRaw"),
    "自动采用是后台派生写：推进 updatedAt 会让用户下一次保存必然 409",
  );
}

// 存量回填是对整库的写操作：默认必须只读，--apply 才落库。
{
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const src = readFileSync(join(import.meta.dirname, "../scripts/backfill-doc-tags.ts"), "utf8");
  check(
    "标签回填脚本默认 dry-run，只有 --apply 才写",
    src.includes('process.argv.includes("--apply")') && src.includes("if (!APPLY) continue;"),
    "整库写操作默认 dry-run 是项目惯例（先看差异清单再确认）",
  );
}

/* ---------------- 守卫：消费端只读有效 tags（P3 口径） ---------------- */

// `tags ∪ aiTags` 的并集写法在 P3 全部下线；任何一个消费端重新并 aiTags，
// 都会让"同一份文档在不同页面标签不同"的老问题复活。
{
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const consumers = [
    "src/lib/wiki/topics.ts",
    "src/lib/wiki/graph.ts",
    "src/lib/wiki/membership.ts",
    "src/lib/wiki/auto-merge.ts",
    "src/lib/wiki/lint.ts",
    "src/lib/wiki/load.ts",
    "src/lib/wiki/sources.ts",
    "src/lib/agent/precompute.ts",
    "src/lib/agent/signals.ts",
    "src/lib/agent/scope.ts",
    "src/lib/chat/context-pack.ts",
  ];
  for (const file of consumers) {
    const src = readFileSync(join(import.meta.dirname, "..", file), "utf8");
    check(
      `消费端只读有效 tags，不再并 aiTags：${file.split("/").pop()}`,
      !src.includes("aiTags"),
      "并集写法回到任何一个消费方，标签口径就又会分裂",
    );
  }
}
