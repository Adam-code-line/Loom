/**
 * 体检问题生命周期（批 3 A4）的回归：纯函数直测 + 写入路径的静态守卫。
 *
 *   npx vitest run verify/wiki-issue-lifecycle.test.ts
 *
 * 覆盖：
 *   1. 分档：孤儿只有主题页可自动归位、幽灵双链只有索引页可重建；其余按 kind 表；
 *   2. 签名：原因文案变化不影响去重；成对问题按对端区分；缺失来源集合排序；
 *   3. 状态机：open / ignored / resolved / superseded 的唯一迁移表；
 *   4. 同步计划：只对扫描到的文档判"消失"、删除置 superseded、忽略优先、L0 修好直接落 resolved；
 *   5. 静态守卫：状态只走 issues.ts、L0 只碰可逆元数据、预计算接线不绕过同步入口。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

import type { LintIssue, LintIssueKind } from "../src/lib/wiki/lint";
import { LINT_ISSUE_KINDS, LINT_ISSUE_KIND_LABELS } from "../src/lib/wiki/lint";
import {
  ISSUE_STATUS_TRANSITIONS,
  ISSUE_TIER_BY_KIND,
  WIKI_ISSUE_STATUSES,
  canTransitionIssue,
  classifyIssueTier,
  issueSignature,
  planIssueSync,
  toDetectedIssues,
  type DetectedIssue,
  type IssueSnapshot,
} from "../src/lib/wiki/issues-pure";

function issue(partial: Partial<LintIssue> & Pick<LintIssue, "kind">): LintIssue {
  return {
    docId: "doc_1",
    title: "定价策略",
    ownerId: "user_1",
    docKind: "note",
    reasons: ["判据一"],
    ...partial,
  };
}

const DETECTED = (signature: string, docId = "doc_1"): DetectedIssue => ({
  signature,
  kind: "orphan",
  docId,
  title: "定价策略",
  tier: "L0",
  reasons: ["无标签", "无共享"],
});

const SNAPSHOT = (
  signature: string,
  status: IssueSnapshot["status"] = "open",
  docId = "doc_1",
): IssueSnapshot => ({ signature, docId, status });

describe("分档（L0 / L1 / L2）", () => {
  it("每个 kind 都有档位（穷尽映射）", () => {
    expect(Object.keys(ISSUE_TIER_BY_KIND).sort()).toEqual([...LINT_ISSUE_KINDS].sort());
    expect(Object.keys(LINT_ISSUE_KIND_LABELS).sort()).toEqual([...LINT_ISSUE_KINDS].sort());
  });

  it("孤儿：主题页 L0（可归位），普通文档 L2（不改正文）", () => {
    expect(classifyIssueTier(issue({ kind: "orphan", docKind: "synthesis" }))).toBe("L0");
    expect(classifyIssueTier(issue({ kind: "orphan", docKind: "note" }))).toBe("L2");
  });

  it("幽灵双链：索引页 L0（重建派生物），普通文档 L1（要改正文）", () => {
    expect(classifyIssueTier(issue({ kind: "ghost_link", docKind: "index" }))).toBe("L0");
    expect(classifyIssueTier(issue({ kind: "ghost_link", docKind: "note" }))).toBe("L1");
  });

  it("正文 / 结构类走提案，矛盾 / 语义只记录", () => {
    expect(classifyIssueTier(issue({ kind: "duplicate_topic", docKind: "synthesis" }))).toBe("L1");
    expect(classifyIssueTier(issue({ kind: "page_schema", docKind: "synthesis" }))).toBe("L1");
    expect(classifyIssueTier(issue({ kind: "dangling_source", docKind: "synthesis" }))).toBe("L1");
    expect(classifyIssueTier(issue({ kind: "conflict_suspect", docKind: "note" }))).toBe("L2");
    expect(classifyIssueTier(issue({ kind: "semantic", docKind: "note" }))).toBe("L2");
  });
});

describe("签名", () => {
  it("原因文案变化不影响签名", () => {
    const a = issueSignature(issue({ kind: "duplicate_topic", relatedDocId: "doc_2", reasons: ["相似 0.80"] }));
    const b = issueSignature(issue({ kind: "duplicate_topic", relatedDocId: "doc_2", reasons: ["相似 0.91"] }));
    expect(a).toBe(b);
  });

  it("成对问题按对端区分", () => {
    const a = issueSignature(issue({ kind: "missing_link", relatedDocId: "doc_2" }));
    const b = issueSignature(issue({ kind: "missing_link", relatedDocId: "doc_3" }));
    expect(a).not.toBe(b);
  });

  it("缺失来源集合排序后稳定", () => {
    const a = issueSignature(issue({ kind: "dangling_source", missingDocIds: ["b", "a"] }));
    const b = issueSignature(issue({ kind: "dangling_source", missingDocIds: ["a", "b"] }));
    expect(a).toBe(b);
  });
});

describe("体检结果 → 待同步问题", () => {
  it("同一签名合并原因，档位随文档分类", () => {
    const detected = toDetectedIssues([
      issue({ kind: "orphan", reasons: ["无标签"] }),
      issue({ kind: "orphan", reasons: ["无共享"] }),
    ]);
    expect(detected).toHaveLength(1);
    expect(detected[0].reasons).toEqual(["无标签", "无共享"]);
    expect(detected[0].tier).toBe("L2");
  });
});

describe("状态机", () => {
  it("迁移表穷尽所有状态", () => {
    expect(Object.keys(ISSUE_STATUS_TRANSITIONS).sort()).toEqual([...WIKI_ISSUE_STATUSES].sort());
  });

  it("允许人显式忽略 / 处理 / 重开", () => {
    expect(canTransitionIssue("open", "ignored")).toBe(true);
    expect(canTransitionIssue("open", "resolved")).toBe(true);
    expect(canTransitionIssue("ignored", "open")).toBe(true);
    expect(canTransitionIssue("resolved", "open")).toBe(true);
    expect(canTransitionIssue("superseded", "open")).toBe(true);
  });

  it("不允许把忽略直接改成失效，或把已处理改回忽略", () => {
    expect(canTransitionIssue("ignored", "superseded")).toBe(false);
    expect(canTransitionIssue("resolved", "ignored")).toBe(false);
  });
});

describe("同步计划", () => {
  it("新问题创建；open / ignored 只刷新；resolved 重新检出则重开", () => {
    const ops = planIssueSync({
      existing: [SNAPSHOT("keep", "open"), SNAPSHOT("ign", "ignored"), SNAPSHOT("done", "resolved")],
      detected: [DETECTED("new"), DETECTED("keep"), DETECTED("ign"), DETECTED("done")],
      scannedDocIds: new Set(["doc_1"]),
      missingDocIds: new Set(),
      fixes: new Map(),
    });
    expect(ops.map((op) => op.op)).toEqual(["create", "refresh", "refresh", "reopen"]);
  });

  it("只对本轮扫描到的文档判消失；没扫到的保持原状", () => {
    const ops = planIssueSync({
      existing: [SNAPSHOT("scanned"), SNAPSHOT("out-of-scope", "open", "doc_2")],
      detected: [],
      scannedDocIds: new Set(["doc_1"]),
      missingDocIds: new Set(),
      fixes: new Map(),
    });
    expect(ops).toEqual([{ op: "resolve", signature: "scanned" }]);
  });

  it("文档已删除 → superseded（比「已修复」诚实）", () => {
    const ops = planIssueSync({
      existing: [SNAPSHOT("gone", "open", "doc_9")],
      detected: [],
      scannedDocIds: new Set(["doc_1"]),
      missingDocIds: new Set(["doc_9"]),
      fixes: new Map(),
    });
    expect(ops).toEqual([{ op: "supersede", signature: "gone" }]);
  });

  it("L0 修好直接落 resolved；人忽略过的问题不自动修", () => {
    const fixMap = new Map([["fixme", { batchId: "batch_1" }]]);
    const fixedOps = planIssueSync({
      existing: [SNAPSHOT("fixme", "open")],
      detected: [DETECTED("fixme")],
      scannedDocIds: new Set(["doc_1"]),
      missingDocIds: new Set(),
      fixes: fixMap,
    });
    expect(fixedOps[0]).toMatchObject({ op: "fixed", fix: { batchId: "batch_1" } });

    const ignoredOps = planIssueSync({
      existing: [SNAPSHOT("fixme", "ignored")],
      detected: [DETECTED("fixme")],
      scannedDocIds: new Set(["doc_1"]),
      missingDocIds: new Set(),
      fixes: fixMap,
    });
    expect(ignoredOps.map((op) => op.op)).toEqual(["refresh"]);
  });

  it("已处理 / 已失效且未再检出 → 不再产生动作", () => {
    const ops = planIssueSync({
      existing: [SNAPSHOT("done", "resolved"), SNAPSHOT("dead", "superseded")],
      detected: [],
      scannedDocIds: new Set(["doc_1"]),
      missingDocIds: new Set(),
      fixes: new Map(),
    });
    expect(ops).toEqual([]);
  });
});

describe("静态守卫：状态与 L0 边界", () => {
  it("状态迁移只在 issues.ts（路由调用统一入口，不直接 update 状态）", () => {
    const issues = readFileSync("src/lib/wiki/issues.ts", "utf8");
    const route = readFileSync("src/app/api/wiki/issues/route.ts", "utf8");
    expect(issues.includes("export async function setWikiIssueStatus")).toBe(true);
    expect(issues.includes("export async function syncWikiIssues")).toBe(true);
    expect(route.includes("setWikiIssueStatus")).toBe(true);
    expect(route.includes("prisma.wikiIssue")).toBe(false);
  });

  it("L0 只碰可逆元数据：修复器只调用归位与索引页重建", () => {
    const fix = readFileSync("src/lib/wiki/issue-fix.ts", "utf8");
    expect(fix.includes("autoPlaceUnplacedTopics")).toBe(true);
    expect(fix.includes("ensureIndexPage")).toBe(true);
    // 不直接写正文 / 不改文档：
    expect(fix.includes("prisma.document")).toBe(false);
    expect(fix.includes("content:")).toBe(false);
  });

  it("预计算接线：修复结果交给同步入口，扫描范围如实传入", () => {
    const precompute = readFileSync("src/lib/agent/precompute.ts", "utf8");
    expect(precompute.includes("applyLowRiskIssueFixes")).toBe(true);
    expect(precompute.includes("syncWikiIssues")).toBe(true);
    expect(precompute.includes("scannedDocIds: new Set(ids)")).toBe(true);
    const runner = readFileSync("src/lib/agent/runner.ts", "utf8");
    expect(runner.includes("taskId: ctx.id")).toBe(true);
  });

  it("表与迁移存在，签名唯一（重跑体检不重复插入）", () => {
    const schema = readFileSync("prisma/schema.prisma", "utf8");
    expect(schema.includes("model WikiIssue")).toBe(true);
    expect(schema.includes("@@unique([ownerId, signature])")).toBe(true);
    const migration = readFileSync(
      "prisma/migrations/20261224150000_wiki_issue_lifecycle/migration.sql",
      "utf8",
    );
    expect(migration.includes('CREATE TABLE IF NOT EXISTS "WikiIssue"')).toBe(true);
    expect(migration.includes("WikiIssue_ownerId_signature_key")).toBe(true);
  });
});
