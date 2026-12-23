/**
 * 今日简报判定与 docKind 保护（BUG：今天生成过《今日上下文》，今日页仍提示未生成）。
 *
 * 根因：后台语义生成会把 docKind 从 brief 改写成 note/analysis，下游按
 * docKind==="brief" 的判定就再也认不出这份文档。这里把两条契约焊死：
 *   1. brief 是合法 docKind，但 AI 永远不会自动产出它；
 *   2. 流程设定的专门类型（brief / index / synthesis）不会被语义生成改写。
 * 同时锁定"历史数据靠标题前缀兜底"的判定口径。
 */
import { check } from "./_harness";

import { AUTO_DOC_KINDS, BRIEF_TITLE_PREFIX, DOC_KINDS, isBriefDoc } from "../src/lib/documents/taxonomy";
import { isBriefPayload } from "../src/lib/documents/brief";
import { shouldAdoptAiDocKind } from "../src/lib/context/semantics";

check(
  "docKind 枚举包含 brief，但 AI 不会自动产出它",
  DOC_KINDS.includes("brief") && !(AUTO_DOC_KINDS as readonly string[]).includes("brief"),
  "brief 只由每日简报流程设置，不能进 AUTO_DOC_KINDS",
);

check(
  "语义生成不改写流程设定的专门类型（brief / index / synthesis）",
  (() => {
    for (const kind of ["brief", "index", "synthesis"]) {
      if (shouldAdoptAiDocKind(kind, false)) return false;
    }
    // 未分类 / 自动类型仍允许 AI 判定
    if (!shouldAdoptAiDocKind("", false)) return false;
    if (!shouldAdoptAiDocKind("note", false)) return false;
    // 人工接管一律不动
    if (shouldAdoptAiDocKind("brief", true)) return false;
    return true;
  })(),
  "否则 brief 会被改写成 note/analysis，今日页就永远认不出已生成的简报",
);

check(
  "历史数据：docKind 被改写后靠标题前缀仍能认出简报",
  isBriefDoc({ docKind: "note", title: `${BRIEF_TITLE_PREFIX} 2025-12-06` }) &&
    isBriefDoc({ docKind: "brief", title: "标题被改过" }) &&
    !isBriefDoc({ docKind: "note", title: "周报" }),
  "判定口径：显式类型优先，标题兜底",
);

check(
  "提案 payload 的简报判定与文档口径一致",
  isBriefPayload({ docKind: "brief", title: "x" }) &&
    isBriefPayload({ docKind: "", title: `${BRIEF_TITLE_PREFIX} 2025-12-06` }) &&
    !isBriefPayload(null) &&
    !isBriefPayload({ docKind: "note", title: "周报" }),
  "pending 提案不能因为 payload 缺 docKind 就漏判",
);
