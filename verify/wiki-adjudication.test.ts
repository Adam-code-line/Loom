/**
 * 待裁决队列（docs/00-总览与理念/第二大脑能力补全方案.md F2）的回归：
 *
 *   1. 纯解析：`## 待确认` 条目 / 正文行内标记 / 稳定去重 key；
 *   2. 裁决校验：每类可用选项、必填说明、长度上限；
 *   3. 起草目标：只让 Agent 走 propose_edit、不带直接改文档指令、含裁决与来源；
 *   4. 越权与红线守卫：可见性谓词、扫描上限诚实暴露、路由不写 Document、
 *      只记录去重 key 不复制检测内容。
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  ADJUDICATION_GOAL_MAX,
  ADJUDICATION_NOTE_MAX,
  buildAdjudicationDraftGoal,
  clampExcerpt,
  conflictAdjudicationKey,
  decisionLabel,
  decisionNeedsNote,
  decisionsForKind,
  markerAdjudicationKey,
  parseConflictMarkers,
  parsePendingNotes,
  pendingAdjudicationKey,
  scopeDocIdsForAdjudication,
  validateAdjudicationDecision,
  type AdjudicationItem,
  type LoadedAdjudicationItem,
  type AdjudicationDecision,
  type AdjudicationKind,
} from "../src/lib/wiki/adjudication";

const conflictItem: AdjudicationItem = {
  key: "conflict:abc",
  kind: "conflict",
  detail: "数值不一致：100 vs 200",
  claims: [
    { docId: "doc_a", docTitle: "定价策略", excerpt: "2024 年团队营收是 100 万。" },
    { docId: "doc_b", docTitle: "渠道管理", excerpt: "2024 年团队营收是 200 万。" },
  ],
  topics: [{ id: "topic_1", title: "营收口径" }],
};

const pendingItem: AdjudicationItem = {
  key: "pending:doc_a:x",
  kind: "pending",
  detail: "来自「## 待确认」小节",
  claims: [{ docId: "doc_a", docTitle: "定价策略", excerpt: "8 人上限来自多个来源。" }],
  topics: [],
};

describe("解析「## 待确认」与正文标记", () => {
  it("逐条取「## 待确认」，跳过占位行，遇到下一个二级标题停止", () => {
    const content = [
      "# 主题",
      "",
      "## 结论",
      "正文结论。",
      "",
      "## 待确认",
      "- 8 人上限来自两个来源，原始出处待确认。",
      "2. 免费额度是否含税？",
      "- 暂无",
      "",
      "## 相关主题",
      "- [[另一个主题]]",
    ].join("\n");
    const notes = parsePendingNotes("doc_1", content);
    expect(notes).toHaveLength(2);
    expect(notes[0].excerpt).toContain("8 人上限");
    expect(notes[1].excerpt).toContain("免费额度");
    expect(notes.every((n) => n.key.startsWith("pending:doc_1:"))).toBe(true);
    expect(parsePendingNotes("doc_1", "# 只有正文\n\n没有待确认小节")).toHaveLength(0);
    expect(parsePendingNotes("doc_1", "## 待确认\n\n- 暂无\n- （无）")).toHaveLength(0);
  });

  it("忽略围栏里的「## 待确认」与待确认小节里的代码块 / 裸链接", () => {
    const decoy = ["```md", "## 待确认", "- 这是代码示例", "```", "## 结论", "正文"].join(
      "\n",
    );
    expect(parsePendingNotes("doc_1", decoy)).toHaveLength(0);

    const malformed = [
      "## 待确认",
      "",
      "*",
      "",
      "```chart",
      '{ "type": "bar",',
      '"data": [1, 2]',
      "```",
      "",
      "[[另一个主题]]",
    ].join("\n");
    expect(parsePendingNotes("doc_1", malformed)).toHaveLength(0);
  });

  it("混合段落与列表时只取列表项；没有列表时仍识别散文条目", () => {
    const mixed = ["## 待确认", "补充说明段落不应被当成条目。", "- 真正的待确认条目。", "- 暂无"].join(
      "\n",
    );
    const notes = parsePendingNotes("doc_1", mixed);
    expect(notes).toHaveLength(1);
    expect(notes[0].excerpt).toBe("真正的待确认条目。");

    const prose = parsePendingNotes("doc_1", "## 待确认\n免费额度是否含税还需要确认。");
    expect(prose).toHaveLength(1);
    expect(prose[0].excerpt).toContain("免费额度");
  });

  it("行内矛盾标记配对上一段正文，不把「## 待确认」里的标记重复算一次", () => {
    const marker = "> ⚠ 与本文已有说法不一致，待确认（数值不一致：100 vs 200）";
    const content = [
      "## 结论",
      "",
      "团队营收是 100 万。",
      "",
      marker,
      "",
      "## 待确认",
      "",
      marker,
      "- 营收口径待核实。",
    ].join("\n");
    const markers = parseConflictMarkers("doc_1", content);
    expect(markers).toHaveLength(1);
    expect(markers[0].excerpt).toBe("团队营收是 100 万。");
    expect(markers[0].detail).toContain("不一致");
    expect(markers[0].key).toBe(
      markerAdjudicationKey("doc_1", "团队营收是 100 万。", marker),
    );
  });

  it("围栏里的标记行不算正文待确认", () => {
    const content = [
      "```md",
      "团队营收是 100 万。",
      "",
      "> ⚠ 与本文已有说法不一致，待确认（数值不一致：100 vs 200）",
      "```",
      "",
      "真正的正文。",
    ].join("\n");
    expect(parseConflictMarkers("doc_1", content)).toHaveLength(0);
  });

  it("key 对空白变化稳定；矛盾 key 对 A/B 顺序不敏感", () => {
    expect(pendingAdjudicationKey("d", "  同一条   待确认 ")).toBe(
      pendingAdjudicationKey("d", "同一条 待确认"),
    );
    expect(
      conflictAdjudicationKey("doc_a", "甲段落", "doc_b", "乙段落"),
    ).toBe(conflictAdjudicationKey("doc_b", "乙段落", "doc_a", "甲段落"));
    expect(
      conflictAdjudicationKey("doc_a", "甲段落", "doc_b", "乙段落"),
    ).not.toBe(conflictAdjudicationKey("doc_a", "甲变了", "doc_b", "乙段落"));
  });

  it("摘录有上限且不保留大段空白", () => {
    const text = clampExcerpt(`开头\n\n\n${"很长".repeat(400)}`, 60);
    expect(text.length).toBeLessThanOrEqual(60);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("裁决校验与选项", () => {
  it("矛盾可选四档，单项待确认只能保留现状或更正", () => {
    expect(decisionsForKind("conflict")).toEqual([
      "adopt_a",
      "adopt_b",
      "keep_both",
      "neither",
    ]);
    expect(decisionsForKind("pending")).toEqual(["resolved", "neither"]);
    expect(decisionsForKind("marker")).toEqual(["resolved", "neither"]);
    expect(decisionLabel("conflict", "neither")).toContain("都不对");
    expect(decisionLabel("pending", "neither")).toContain("需更正");
    expect(decisionNeedsNote("conflict", "keep_both")).toBe(true);
    expect(decisionNeedsNote("conflict", "adopt_a")).toBe(false);
  });

  it("按类型校验选项；keep_both / neither 必填说明；超长拒绝", () => {
    expect(validateAdjudicationDecision("conflict", "adopt_a", "")).toEqual({
      ok: true,
      decision: "adopt_a",
      note: "",
    });
    expect(validateAdjudicationDecision("pending", "adopt_a", "").ok).toBe(false);
    expect(validateAdjudicationDecision("conflict", "keep_both", "   ").ok).toBe(false);
    expect(validateAdjudicationDecision("conflict", "neither", "正确说法：150 万").ok).toBe(
      true,
    );
    expect(validateAdjudicationDecision("pending", "resolved", "").ok).toBe(true);
    expect(validateAdjudicationDecision("pending", "resolved", 123 as unknown).ok).toBe(false);
    expect(
      validateAdjudicationDecision("conflict", "keep_both", "x".repeat(ADJUDICATION_NOTE_MAX + 1))
        .ok,
    ).toBe(false);
    expect(validateAdjudicationDecision("conflict", "bogus", "").ok).toBe(false);
  });
});

describe("按裁决组装起草任务目标", () => {
  it("指定一侧：目标引用两侧文档并要求修订矛盾侧，只走 propose_edit", () => {
    const goal = buildAdjudicationDraftGoal(conflictItem, "adopt_a", "");
    expect(goal).toContain("propose_edit");
    expect(goal).toContain("绝对不能直接修改文档");
    expect(goal).toContain("docId=doc_a");
    expect(goal).toContain("docId=doc_b");
    expect(goal).toContain("以说法 A 为准");
    expect(goal).toContain("营收口径");
    expect(goal.length).toBeLessThanOrEqual(ADJUDICATION_GOAL_MAX);
  });

  it("保留双方 / 都不对：把用户说明带进目标，并保留主题页检查", () => {
    const keep = buildAdjudicationDraftGoal(
      conflictItem,
      "keep_both",
      "A 适用于默认配置，B 适用于开启压缩后的场景。",
    );
    expect(keep).toContain("A 适用于默认配置");
    expect(keep).toContain("适用条件");
    expect(keep).toContain("移除已解决的「待确认」标记");

    const neither = buildAdjudicationDraftGoal(conflictItem, "neither", "正确结论是 150 万。");
    expect(neither).toContain("正确结论是 150 万");
    expect(neither).toContain("正确说法：");
  });

  it("单项待确认：更正走对应文档，保留现状明确无需改正文", () => {
    const fix = buildAdjudicationDraftGoal(pendingItem, "neither", "实际是 10 人上限。");
    expect(fix).toContain("实际是 10 人上限");
    expect(fix).toContain("docId=doc_a");
    expect(fix).toContain("propose_edit");

    const resolved = buildAdjudicationDraftGoal(pendingItem, "resolved", "");
    expect(resolved).toContain("无需修改正文");
    expect(resolved.length).toBeLessThanOrEqual(ADJUDICATION_GOAL_MAX);
  });

  it("超长输入仍压在 2000 字上限内", () => {
    const item: AdjudicationItem = {
      ...conflictItem,
      claims: conflictItem.claims.map((claim) => ({
        ...claim,
        docTitle: "长".repeat(300),
        excerpt: "长".repeat(600),
      })),
      topics: Array.from({ length: 20 }, (_, i) => ({
        id: `t_${i}`,
        title: "主题".repeat(100),
      })),
    };
    const goal = buildAdjudicationDraftGoal(item, "keep_both", "说".repeat(2000));
    expect(goal.length).toBeLessThanOrEqual(ADJUDICATION_GOAL_MAX);
  });

  it("任务 scope 带来源与主题页 docIds，去重且带上限", () => {
    const ids = scopeDocIdsForAdjudication({
      ...conflictItem,
      topics: [
        conflictItem.topics[0],
        { id: "doc_a", title: "重复" },
        { id: "topic_2", title: "另一个主题" },
      ],
    });
    expect(ids).toEqual(["doc_a", "doc_b", "topic_1", "topic_2"]);
    expect(scopeDocIdsForAdjudication({ ...conflictItem, topics: [] })).toEqual([
      "doc_a",
      "doc_b",
    ]);
  });
});

describe("F2 守卫：权限 / 上限 / Agent 红线 / 数据最小化", () => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const migration = readFileSync(
    "prisma/migrations/20261215160000_wiki_adjudication/migration.sql",
    "utf8",
  );
  const loader = readFileSync("src/lib/wiki/adjudication-load.ts", "utf8");
  const route = readFileSync("src/app/api/wiki/adjudications/route.ts", "utf8");
  const page = readFileSync("src/app/docs/wiki/adjudications/page.tsx", "utf8");
  const queue = readFileSync("src/components/wiki/AdjudicationQueue.tsx", "utf8");
  const home = readFileSync("src/app/docs/wiki/page.tsx", "utf8");
  const docPage = readFileSync("src/app/docs/[id]/page.tsx", "utf8");
  const sidebar = readFileSync("src/components/knowledge/KnowledgeSidebar.tsx", "utf8");
  const observability = readFileSync("src/lib/observability.ts", "utf8");

  it("只持久化已裁决去重记录：owner+key 唯一，不存正文/摘录", () => {
    expect(schema).toContain("model WikiAdjudication");
    expect(schema).toMatch(/@@unique\(\[ownerId, key\]\)/);
    expect(migration).toContain('CREATE TABLE "WikiAdjudication"');
    expect(migration).toContain('CREATE UNIQUE INDEX "WikiAdjudication_ownerId_key_key"');
    expect(migration).toContain('"decision" TEXT NOT NULL');
    expect(migration).toContain('"actorId" TEXT NOT NULL');
    expect(migration).toContain('"decidedAt" TIMESTAMP(3)');
    expect(migration).not.toContain('"content"');
    expect(migration).not.toContain('"excerpt"');
    expect(migration).not.toContain('"title"');
  });

  it("取数只汇总可见文档；上限诚实返回 truncated / scanTruncated；复用现有检测", () => {
    expect(loader).toContain('docVisibleWhere(visibility, "view")');
    expect(loader).toContain('docVisibleWhere(visibility, "edit")');
    expect(loader).toContain("briefDocWhere()");
    expect(loader).toContain("take: ADJUDICATION_SCAN_CAP + 1");
    expect(loader).toContain("findConflictSuspects(lintInputs)");
    expect(loader).toContain("parsePendingNotes");
    expect(loader).toContain("parseConflictMarkers");
    expect(loader).toContain("prisma.wikiAdjudication.findMany");
    expect(loader).toContain("scanTruncated:");
    expect(loader).toContain("truncated: total > items.length");
    expect(loader).toContain("editableDocIds");
    expect(loader).toContain("draftable");
    expect(loader).not.toContain("prisma.document.create");
    expect(loader).not.toContain("prisma.document.update");
  });

  it("路由不直接改文档：记录去重 + 显式 draft 才派 custom 任务，事件不落用户内容", () => {
    expect(route).toContain("requireUser(req)");
    expect(route).toContain("loadAdjudications(user.id)");
    expect(route).toContain("validateAdjudicationDecision");
    expect(route).toContain("buildAdjudicationDraftGoal");
    expect(route).toContain("scopeDocIdsForAdjudication");
    expect(route).toContain("prisma.wikiAdjudication.upsert");
    expect(route).toContain('kind: "custom"');
    expect(route).toContain('source: "wiki"');
    expect(route).toContain('body?.draft === true');
    expect(route).toContain('logEvent("wiki.adjudication"');
    expect(route).not.toContain("prisma.document.create");
    expect(route).not.toContain("prisma.document.update");
    expect(route).not.toContain("finalizeNewDoc");
    expect(route).not.toContain("applyProposal");
    // 事件字段不含 note / excerpt / title。
    const eventCall = route.slice(route.indexOf('logEvent("wiki.adjudication"'));
    const eventBlock = eventCall.slice(0, eventCall.indexOf("});") + 3);
    expect(eventBlock).toContain("hasNote");
    expect(eventBlock).not.toContain("note:");
    expect(eventBlock).not.toContain("excerpt");
    expect(eventBlock).not.toContain("title");
    expect(observability).toContain('"wiki.adjudication"');
    expect(observability).toMatch(/case "wiki\.adjudication":/);
  });

  it("队列一次只看一条、可跳过可回退，默认不派 AI；两处入口与侧栏可达", () => {
    expect(queue).toContain("一次只看一条");
    expect(queue).toContain("先跳过");
    expect(queue).toContain("上一条");
    expect(queue).toContain("回到上一条");
    expect(queue).toContain("记录裁决");
    expect(queue).toContain("让 AI 按我的裁决起草提案");
    expect(queue).toContain('fetch("/api/wiki/adjudications"');
    expect(queue).toContain("不会改文档");
    expect(queue).toContain("签收前正文不会变化");
    expect(queue).toContain("items[index]");
    expect(queue).not.toContain("useEffect(() => {\n    void fetch");

    expect(page).toContain("loadAdjudications(user.id)");
    expect(page).toContain("AdjudicationQueue");
    expect(page).toContain("ADJUDICATION_SCAN_CAP");
    expect(page).toContain("下界");
    expect(home).toContain("loadAdjudications(user.id");
    expect(home).toContain("adjudicationSummary");
    expect(docPage).toContain("loadDocPendingAdjudications");
    expect(docPage).toContain("DocAdjudicationStrip");
    expect(sidebar).toContain('href="/docs/wiki/adjudications"');
    expect(sidebar).toContain('view === "adjudications"');
    const entry = readFileSync("src/components/wiki/AdjudicationEntry.tsx", "utf8");
    expect(entry).toContain("AdjudicationHintBand");
    expect(entry).toContain("不会自动改文档");
    expect(entry).not.toContain("excerpt");
  });
});

// 确保类型在测试编译中也被使用（LoadedAdjudicationItem / Decision / Kind）。
const _typeCheck: {
  item: LoadedAdjudicationItem;
  decision: AdjudicationDecision;
  kind: AdjudicationKind;
} | null = null;
void _typeCheck;
