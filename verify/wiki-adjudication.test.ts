/**
 * 待裁决（docs/00-总览与理念/第二大脑能力补全方案.md F2；2026-12-17 方案 A 简化）的回归：
 *
 *   1. 纯解析：`## 待确认` 条目 / 正文行内标记 / 稳定去重 key；
 *   2. 裁决校验：整篇只有保留现状 / 需更正两档，需更正必填说明；
 *   3. 起草目标：一篇一目标，只让 Agent 走 propose_edit、含全部待确认与正确说法；
 *   4. 越权与红线守卫：可见性谓词、30 天折叠、扫描上限诚实暴露、冲突不进队列、
 *      路由不写 Document、只记录去重 key 不复制检测内容。
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  ADJUDICATION_DECISIONS,
  ADJUDICATION_GOAL_MAX,
  ADJUDICATION_NOTE_MAX,
  ADJUDICATION_RECENT_DAYS,
  buildAdjudicationDraftGoal,
  clampExcerpt,
  decisionHint,
  decisionLabel,
  decisionNeedsNote,
  isOlderAdjudicationDoc,
  markerAdjudicationKey,
  parseConflictMarkers,
  parsePendingNotes,
  pendingAdjudicationKey,
  scopeDocIdsForAdjudication,
  validateAdjudicationDecision,
  type AdjudicationDoc,
  type AdjudicationEntry,
  type LoadedAdjudicationDoc,
} from "../src/lib/wiki/adjudication";

const doc: AdjudicationDoc = {
  docId: "doc_a",
  docTitle: "定价策略",
  entries: [
    {
      key: "pending:doc_a:x",
      kind: "pending",
      excerpt: "8 人上限来自多个来源。",
      detail: "来自「## 待确认」小节",
    },
    {
      key: "marker:doc_a:y",
      kind: "marker",
      excerpt: "团队营收是 100 万。",
      detail: "与本文已有说法不一致，待确认（数值不一致：100 vs 200）",
    },
  ],
  topics: [{ id: "topic_1", title: "营收口径" }],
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

  it("行内待确认标记配对上一段正文，不把「## 待确认」里的标记重复算一次", () => {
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

  it("key 对空白变化稳定，且不同文档 / 不同条目不会撞 key", () => {
    expect(pendingAdjudicationKey("d", "  同一条   待确认 ")).toBe(
      pendingAdjudicationKey("d", "同一条 待确认"),
    );
    expect(pendingAdjudicationKey("d", "同一条 待确认")).not.toBe(
      pendingAdjudicationKey("other", "同一条 待确认"),
    );
    const marker = "> ⚠ 与已有说法不一致，待确认";
    expect(markerAdjudicationKey("d", "原段落", marker)).toBe(
      markerAdjudicationKey("d", "  原段落 ", `  ${marker} `),
    );
    expect(markerAdjudicationKey("d", "原段落", marker)).not.toBe(
      markerAdjudicationKey("d", "改过的段落", marker),
    );
  });

  it("摘录有上限且不保留大段空白", () => {
    const text = clampExcerpt(`开头\n\n\n${"很长".repeat(400)}`, 60);
    expect(text.length).toBeLessThanOrEqual(60);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("裁决校验与选项", () => {
  it("整篇只有两档：都已核实保留现状 / 需更正写一句正确说法", () => {
    expect(ADJUDICATION_DECISIONS).toEqual(["resolved", "neither"]);
    expect(decisionLabel("resolved")).toBe("都已核实，保留现状");
    expect(decisionLabel("neither")).toContain("需更正");
    expect(decisionHint("resolved")).toContain("保留现状");
    expect(decisionHint("neither")).toContain("正确说法");
    expect(decisionNeedsNote("resolved")).toBe(false);
    expect(decisionNeedsNote("neither")).toBe(true);
  });

  it("保留现状无需说明；需更正必填说明；超长与非法选项拒绝", () => {
    expect(validateAdjudicationDecision("resolved", "")).toEqual({
      ok: true,
      decision: "resolved",
      note: "",
    });
    expect(validateAdjudicationDecision("resolved", undefined)).toEqual({
      ok: true,
      decision: "resolved",
      note: "",
    });
    expect(validateAdjudicationDecision("neither", "   ").ok).toBe(false);
    expect(validateAdjudicationDecision("neither", "实际是 10 人上限。")).toEqual({
      ok: true,
      decision: "neither",
      note: "实际是 10 人上限。",
    });
    expect(validateAdjudicationDecision("resolved", 123 as unknown).ok).toBe(false);
    expect(
      validateAdjudicationDecision("neither", "x".repeat(ADJUDICATION_NOTE_MAX + 1)).ok,
    ).toBe(false);
    // 旧版本的冲突选项已移除，不能绕过校验。
    expect(validateAdjudicationDecision("adopt_a", "").ok).toBe(false);
    expect(validateAdjudicationDecision("conflict", "").ok).toBe(false);
  });

  it("超过 30 天没有更新归入更早", () => {
    const day = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    expect(ADJUDICATION_RECENT_DAYS).toBe(30);
    expect(isOlderAdjudicationDoc(now - 29 * day, now)).toBe(false);
    expect(isOlderAdjudicationDoc(now - 30 * day, now)).toBe(false);
    expect(isOlderAdjudicationDoc(now - 30 * day - 1, now)).toBe(true);
  });
});

describe("按裁决组装起草任务目标（一篇一目标）", () => {
  it("需更正：带正确说法、整篇待确认条目与主题页检查，只走 propose_edit", () => {
    const goal = buildAdjudicationDraftGoal(doc, "neither", "实际是 10 人上限。");
    expect(goal).toContain("propose_edit");
    expect(goal).toContain("绝对不能直接修改文档");
    expect(goal).toContain("docId=doc_a");
    expect(goal).toContain("实际是 10 人上限");
    expect(goal).toContain("正确说法：");
    expect(goal).toContain("待确认条目");
    expect(goal).toContain("正文待确认标记");
    expect(goal).toContain("营收口径");
    expect(goal).toContain("移除已解决的「待确认」小节条目或 ⚠ 待确认标记");
    expect(goal.length).toBeLessThanOrEqual(ADJUDICATION_GOAL_MAX);
  });

  it("保留现状：明确无需改正文，但仍只允许 propose_edit", () => {
    const goal = buildAdjudicationDraftGoal(doc, "resolved", "");
    expect(goal).toContain("无需修改正文");
    expect(goal).toContain("propose_edit");
    expect(goal).toContain("docId=doc_a");
    expect(goal.length).toBeLessThanOrEqual(ADJUDICATION_GOAL_MAX);
  });

  it("条目很多时只列前 5 条并提示另有同篇待确认", () => {
    const many: AdjudicationDoc = {
      ...doc,
      entries: Array.from({ length: 8 }, (_, i) => ({
        key: `pending:doc_a:${i}`,
        kind: "pending" as const,
        excerpt: `第 ${i + 1} 条待确认`,
        detail: "来自「## 待确认」小节",
      })),
    };
    const goal = buildAdjudicationDraftGoal(many, "resolved", "");
    expect(goal).toContain("第 1 条待确认");
    expect(goal).not.toContain("第 6 条待确认");
    expect(goal).toContain("另有 3 条同篇待确认");
  });

  it("超长输入仍压在 2000 字上限内", () => {
    const huge: AdjudicationDoc = {
      docId: "doc_long",
      docTitle: "长".repeat(300),
      entries: Array.from({ length: 20 }, (_, i) => ({
        key: `pending:doc_long:${i}`,
        kind: "pending" as const,
        excerpt: "长".repeat(600),
        detail: "来自「## 待确认」小节",
      })),
      topics: Array.from({ length: 20 }, (_, i) => ({
        id: `t_${i}`,
        title: "主题".repeat(100),
      })),
    };
    const goal = buildAdjudicationDraftGoal(huge, "neither", "说".repeat(2000));
    expect(goal.length).toBeLessThanOrEqual(ADJUDICATION_GOAL_MAX);
  });

  it("任务 scope 带来源文档与主题页 docIds，去重且带上限", () => {
    const ids = scopeDocIdsForAdjudication({
      ...doc,
      topics: [
        doc.topics[0],
        { id: "doc_a", title: "重复" },
        { id: "topic_2", title: "另一个主题" },
      ],
    });
    expect(ids).toEqual(["doc_a", "topic_1", "topic_2"]);
    expect(scopeDocIdsForAdjudication({ ...doc, topics: [] })).toEqual(["doc_a"]);
    const many = scopeDocIdsForAdjudication({
      ...doc,
      topics: Array.from({ length: 25 }, (_, i) => ({ id: `t_${i}`, title: "主题" })),
    });
    expect(many).toHaveLength(20);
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
  const entry = readFileSync("src/components/wiki/AdjudicationEntry.tsx", "utf8");
  const home = readFileSync("src/app/docs/wiki/page.tsx", "utf8");
  const wikiHome = readFileSync("src/components/wiki/WikiHome.tsx", "utf8");
  const docPage = readFileSync("src/app/docs/[id]/page.tsx", "utf8");
  const sidebar = readFileSync("src/components/knowledge/KnowledgeSidebar.tsx", "utf8");
  const observability = readFileSync("src/lib/observability.ts", "utf8");
  const lint = readFileSync("src/lib/wiki/lint.ts", "utf8");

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

  it("取数只汇总可见文档，显式待确认按文档聚合；冲突留在体检报告不进入队列", () => {
    expect(loader).toContain('docVisibleWhere(visibility, "view")');
    expect(loader).toContain('docVisibleWhere(visibility, "edit")');
    expect(loader).toContain("briefDocWhere()");
    expect(loader).toContain("take: ADJUDICATION_SCAN_CAP + 1");
    expect(loader).toContain("updatedAt: { gte: cutoff }");
    expect(loader).toContain("updatedAt: { lt: cutoff }");
    expect(loader).toContain("parsePendingNotes");
    expect(loader).toContain("parseConflictMarkers");
    expect(loader).toContain("prisma.wikiAdjudication.findMany");
    expect(loader).toContain("scanTruncated:");
    expect(loader).toContain("truncated: total > items.length");
    expect(loader).toContain("editable: editable.has(row.id)");
    expect(loader).toContain("older: isOlder");
    expect(loader).not.toContain("findConflictSuspects");
    expect(loader).not.toContain("detectConflict");
    expect(loader).not.toContain("conflict:");
    expect(loader).not.toContain("prisma.document.create");
    expect(loader).not.toContain("prisma.document.update");

    // 体检仍保留疑似矛盾清单。
    expect(lint).toContain("findConflictSuspects");
    expect(lint).toContain('kind: "conflict_suspect"');
  });

  it("路由不直接改文档：整篇记录去重 + 显式 draft 才派 custom 任务，事件不落用户内容", () => {
    expect(route).toContain("requireUser(req)");
    expect(route).toContain("loadAdjudications(user.id)");
    expect(route).toContain("validateAdjudicationDecision");
    expect(route).toContain("buildAdjudicationDraftGoal");
    expect(route).toContain("scopeDocIdsForAdjudication");
    expect(route).toContain("prisma.$transaction");
    expect(route).toContain("group.entries.map");
    expect(route).toContain("prisma.wikiAdjudication.upsert");
    expect(route).toContain('kind: "custom"');
    expect(route).toContain('source: "wiki"');
    expect(route).toContain('body?.draft === true');
    expect(route).toContain('checked.decision === "resolved"');
    expect(route).toContain("!group.editable");
    expect(route).toContain("缺少待裁决文档");
    expect(route).toContain("loadAdjudications(user.id)");
    expect(route).not.toContain("prisma.document.create");
    expect(route).not.toContain("prisma.document.update");
    expect(route).not.toContain("finalizeNewDoc");
    expect(route).not.toContain("applyProposal");
    // 事件字段不含 note / excerpt / title / docTitle。
    const eventCall = route.slice(route.lastIndexOf('logEvent("wiki.adjudication"'));
    const eventBlock = eventCall.slice(0, eventCall.indexOf("});") + 3);
    expect(eventBlock).toContain("outcome:");
    expect(eventBlock).toContain("decision:");
    expect(eventBlock).toContain("hasNote");
    expect(eventBlock).toContain("entries:");
    expect(eventBlock).not.toContain("note:");
    expect(eventBlock).not.toContain("excerpt");
    expect(eventBlock).not.toContain("title");
    expect(observability).toContain('"wiki.adjudication"');
    expect(observability).toMatch(/case "wiki\.adjudication":/);
  });

  it("队列一篇一屏、最多展示 3 条同篇待确认、可跳过可回退，默认不派 AI", () => {
    expect(queue).toContain("一次只看一篇");
    expect(queue).toContain("先跳过");
    expect(queue).toContain("上一条");
    expect(queue).toContain("回到上一条");
    expect(queue).toContain("记录裁决");
    expect(queue).toContain("让 AI 按我的裁决起草提案");
    expect(queue).toContain("ADJUDICATION_SHOWN_PER_DOC");
    expect(queue).toContain("另有 ");
    expect(queue).toContain("展开更早的待确认");
    expect(queue).toContain("收起更早的待确认");
    expect(queue).toContain('fetch("/api/wiki/adjudications"');
    expect(queue).toContain("docId: current.docId");
    expect(queue).toContain("不会改文档");
    expect(queue).toContain("签收前正文不会变化");
    expect(queue).toMatch(/items\[index\]/);
    expect(queue).not.toContain("conflict");
    expect(queue).not.toMatch(/useEffect\(\(\) => \{\s*void fetch/);

    expect(page).toContain("loadAdjudications(user.id)");
    expect(page).toContain("AdjudicationQueue");
    expect(page).toContain("initialDocId={params.doc}");
    expect(page).toContain("ADJUDICATION_SCAN_CAP");
    expect(page).not.toContain("countLabel");
    expect(page).not.toContain("<dl");
  });

  it("入口只留侧栏与文档页内联：首页不再挂提示带，也不显示全库总数", () => {
    expect(home).not.toContain("loadAdjudications");
    expect(home).not.toContain("adjudicationSummary");
    expect(wikiHome).not.toContain("AdjudicationHintBand");
    expect(wikiHome).not.toContain("adjudicationSummary");

    expect(docPage).toContain("loadDocPendingAdjudications");
    expect(docPage).toContain("DocAdjudicationStrip");
    expect(docPage).toContain("?doc=");
    expect(docPage).not.toContain("?item=");

    expect(sidebar).toContain('href="/docs/wiki/adjudications"');
    expect(sidebar).toContain('view === "adjudications"');
    expect(sidebar).not.toContain("矛盾与「待确认」");

    expect(entry).toContain("DocAdjudicationStrip");
    expect(entry).toContain("不会自动改正文");
    expect(entry).not.toContain("AdjudicationHintBand");
    expect(entry).not.toContain("excerpt");
  });
});

// 确保类型在测试编译中也被使用（LoadedAdjudicationDoc / AdjudicationEntry）。
const _typeCheck: {
  item: LoadedAdjudicationDoc | null;
  entry: AdjudicationEntry | null;
} = { item: null, entry: null };
void _typeCheck;
