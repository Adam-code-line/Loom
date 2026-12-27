/**
 * 文档体检（智库实施方案 P2 + Agent A2 扩展）的回归：纯函数直测，不连库。
 *
 *   npx vitest run verify/wiki-lint.test.ts
 *
 * 覆盖：
 *   1. 孤立四条判据各自成立、占一不报 / 占二才报
 *   2. 语义缺失：failed / 哈希过期 / 从未生成；草稿跳过
 *   3. 引用失效：存在/缺失混合、顺序保持
 *   4. A2 新规则：幽灵双链 / 空壳主题 / 重复主题（标题 Dice + 向量否决）
 *   5. lintWiki 汇总：六类问题一次算完、checked 计数、重复主题成对记账
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { contentHash } from "../src/lib/wiki/content-hash";
import {
  DUPLICATE_TOPIC_VECTOR_MIN,
  EMPTY_TOPIC_MAX_SOURCES,
  LINT_ISSUE_KIND_LABELS,
  MISSING_CAPTION_HINT_MIN,
  ORPHAN_MIN_REASONS,
  TITLE_DUPLICATE_THRESHOLD,
  cosineSimilarity,
  danglingSourceIds,
  emptyTopicReasons,
  findDuplicateTopics,
  findConflictSuspects,
  findMissingLinks,
  ghostLinkReasons,
  indexManualReasons,
  lintWiki,
  orphanReasons,
  semanticReasons,
  titleSimilarity,
  topicPageSchemaReasons,
  TOPIC_PAGE_SECTIONS,
} from "../src/lib/wiki/lint";
import type { LintDocInput } from "../src/lib/wiki/lint";

/** 健康基线：有标签、有分类、有溯源、已共享、语义新鲜。 */
function healthy(partial: Partial<LintDocInput> = {}): LintDocInput {
  const content = partial.content ?? "# 定价策略\n\n结论先行的一段整理。";
  return {
    id: "doc_1",
    title: "定价策略",
    ownerId: "user_1",
    inbox: false,
    // 基线用普通笔记：synthesis（主题页）会触发"空壳主题"规则，基线不该背这个。
    docKind: "note",
    tags: ["定价"],
    sourceConversationId: "conv_1",
    sourceMessageIds: ["msg_1"],
    shared: true,
    semanticsStatus: "ok",
    semanticsHash: contentHash(content),
    content,
    sourceDocIds: [],
    ...partial,
  };
}

describe("孤立判据（四条占二）", () => {
  it("健康文档零原因", () => {
    expect(orphanReasons(healthy())).toEqual([]);
  });

  it("四条各自能被触发", () => {
    expect(orphanReasons(healthy({ tags: [] }))).toEqual(["无标签"]);
    expect(orphanReasons(healthy({ docKind: "" }))).toEqual(["未分类"]);
    expect(orphanReasons(healthy({ sourceConversationId: null, sourceMessageIds: [] }))).toEqual([
      "无溯源",
    ]);
    expect(orphanReasons(healthy({ shared: false }))).toEqual(["无共享"]);
  });

  it("占一不报，占二报（阈值导出为契约）", () => {
    const one = healthy({ tags: [] });
    expect(orphanReasons(one)).toHaveLength(1);
    expect(orphanReasons(one).length >= ORPHAN_MIN_REASONS).toBe(false);

    const two = healthy({ tags: [], shared: false });
    expect(orphanReasons(two)).toEqual(["无标签", "无共享"]);
    expect(orphanReasons(two).length >= ORPHAN_MIN_REASONS).toBe(true);
  });
});

describe("语义缺失判据", () => {
  it("failed 报失败", () => {
    expect(semanticReasons(healthy({ semanticsStatus: "failed" }))).toContain("语义生成失败");
  });

  it("内容已改（哈希不一致）报过期", () => {
    const doc = healthy();
    const stale = healthy({ content: doc.content + "\n\n新加的一段。", semanticsHash: doc.semanticsHash });
    expect(semanticReasons(stale)).toEqual(["AI 语义过期（内容已改，建议重新生成）"]);
  });

  it("从未生成（无哈希）报尚未生成", () => {
    expect(semanticReasons(healthy({ semanticsHash: "" }))).toEqual(["语义字段尚未生成"]);
  });

  it("草稿跳过：inbox 不查语义（本来就不排程）", () => {
    expect(semanticReasons(healthy({ inbox: true, semanticsStatus: "failed", semanticsHash: "" }))).toEqual([]);
  });
});

describe("引用失效判据", () => {
  const input = healthy({ sourceDocIds: ["doc_a", "doc_b", "doc_c"] });
  const existing = new Set(["doc_a", "doc_c", "doc_x"]);

  it("只报不存在的，顺序保持落库顺序", () => {
    expect(danglingSourceIds(input, existing)).toEqual(["doc_b"]);
  });

  it("全存在时空数组；空引用不误报", () => {
    expect(danglingSourceIds(input, new Set(["doc_a", "doc_b", "doc_c"]))).toEqual([]);
    expect(danglingSourceIds(healthy(), existing)).toEqual([]);
  });
});

describe("幽灵双链（A2）", () => {
  it("每条未解析出链报一条原因；空列表不报", () => {
    expect(ghostLinkReasons(healthy({ ghostLinkTitles: ["不存在的页"] }))).toEqual([
      "幽灵双链：[[不存在的页]] 没有对应文档",
    ]);
    expect(ghostLinkReasons(healthy())).toEqual([]);
  });
});

describe("空壳主题页（A2）", () => {
  it("synthesis 来源 ≤ 1 才报；普通笔记不报", () => {
    expect(emptyTopicReasons(healthy({ docKind: "synthesis", sourceDocIds: [] }))).toEqual([
      `主题页只有 0 个来源文档（至少 2 篇才算有支撑）`,
    ]);
    expect(
      emptyTopicReasons(
        healthy({ docKind: "synthesis", sourceDocIds: Array(EMPTY_TOPIC_MAX_SOURCES).fill("d") }),
      ),
    ).toHaveLength(1);
    expect(
      emptyTopicReasons(healthy({ docKind: "synthesis", sourceDocIds: ["a", "b"] })),
    ).toEqual([]);
    // 普通笔记不背这条——空 sourceDocIds 是常态。
    expect(emptyTopicReasons(healthy({ docKind: "note" }))).toEqual([]);
  });
});

describe("重复主题页（A2：标题近似 + 向量否决）", () => {
  it("titleSimilarity：归一化后相同记 1，近似按 bigram、无关为 0", () => {
    expect(titleSimilarity("定价策略", "定价策略")).toBe(1);
    expect(titleSimilarity(" 定价 策略！", "定价策略")).toBe(1);
    expect(titleSimilarity("定价策略分析", "定价策略")).toBeGreaterThanOrEqual(
      TITLE_DUPLICATE_THRESHOLD,
    );
    expect(titleSimilarity("定价策略", "团队协作")).toBeLessThan(TITLE_DUPLICATE_THRESHOLD);
    // 单字没有 bigram：不误报
    expect(titleSimilarity("前", "钱")).toBe(0);
  });

  it("cosineSimilarity：同向 = 1、维度不一致 / 零向量记 0", () => {
    expect(cosineSimilarity([1, 2], [1, 2])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });

  it("只比 synthesis 对；标题近似 + 无向量 → 报（仅标题判断）", () => {
    const dups = findDuplicateTopics([
      healthy({ id: "a", title: "定价策略", docKind: "synthesis", sourceDocIds: ["s1", "s2"] }),
      healthy({ id: "b", title: "定价策略分析", docKind: "synthesis", sourceDocIds: ["s1", "s2"] }),
    ]);
    expect(dups).toHaveLength(1);
    expect(dups[0].vectorScore).toBeNull();
  });

  it("有向量时向量是否决权：低于门槛不报，高于门槛才报", () => {
    const near = [
      healthy({ id: "a", title: "定价策略", docKind: "synthesis", docEmbedding: [1, 0] }),
      healthy({ id: "b", title: "定价策略分析", docKind: "synthesis", docEmbedding: [0.5, 0.5] }),
    ];
    expect(cosineSimilarity([1, 0], [0.5, 0.5])).toBeLessThan(DUPLICATE_TOPIC_VECTOR_MIN);
    expect(findDuplicateTopics(near)).toHaveLength(0);

    const same = findDuplicateTopics([
      healthy({ id: "a", title: "定价策略", docKind: "synthesis", docEmbedding: [1, 0] }),
      healthy({ id: "b", title: "定价策略分析", docKind: "synthesis", docEmbedding: [1, 0.05] }),
    ]);
    expect(same).toHaveLength(1);
    expect(same[0].vectorScore).toBeGreaterThanOrEqual(DUPLICATE_TOPIC_VECTOR_MIN);
  });
});

describe("缺失互链（P0-3）", () => {
  it("共享标签且正文没有互链 → 成对报；一侧已链则不报", () => {
    const a = healthy({ id: "a", title: "定价策略", tags: ["定价"], content: "正文甲" });
    const b = healthy({ id: "b", title: "渠道管理", tags: ["定价"], content: "正文乙" });
    const pairs = findMissingLinks([a, b]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].sharedTags).toEqual(["定价"]);

    const linked = healthy({
      id: "b",
      title: "渠道管理",
      tags: ["定价"],
      content: "正文乙，参见 [[定价策略]]。",
    });
    expect(findMissingLinks([a, linked])).toHaveLength(0);
  });

  it("草稿不参与；无共享标签也无向量 → 不报", () => {
    const a = healthy({ id: "a", title: "甲", tags: ["x"], content: "正文甲" });
    const b = healthy({ id: "b", title: "乙", tags: ["y"], content: "正文乙" });
    expect(findMissingLinks([a, b])).toHaveLength(0);
    expect(findMissingLinks([a, { ...b, tags: ["x"], inbox: true }])).toHaveLength(0);
  });

  it("向量近邻可触发（无共享标签）", () => {
    const a = healthy({ id: "a", title: "甲", tags: [], docEmbedding: [1, 0] });
    const b = healthy({ id: "b", title: "乙", tags: [], docEmbedding: [1, 0.05] });
    expect(findMissingLinks([a, b])).toHaveLength(1);
  });
});

describe("疑似矛盾（P0-3）", () => {
  it("共享标签 + 相反数值 → 成对报，原因带数值差异", () => {
    const a = healthy({ id: "a", title: "甲", tags: ["营收"], content: "2024 年团队营收是 100 万。" });
    const b = healthy({ id: "b", title: "乙", tags: ["营收"], content: "2024 年团队营收是 200 万。" });
    const suspects = findConflictSuspects([a, b]);
    expect(suspects).toHaveLength(1);
    expect(suspects[0].detail).toContain("100");

    const report = lintWiki([a, b], new Set(["a", "b"]));
    expect(report.issues.filter((i) => i.kind === "conflict_suspect")).toHaveLength(2);
  });

  it("无共享标签 / 草稿 / 一致结论 → 不报", () => {
    const a = healthy({ id: "a", title: "甲", tags: ["营收"], content: "营收 100 万。" });
    const b = healthy({ id: "b", title: "乙", tags: ["其他"], content: "营收 200 万。" });
    expect(findConflictSuspects([a, b])).toHaveLength(0);
    expect(findConflictSuspects([a, { ...b, tags: ["营收"], inbox: true }])).toHaveLength(0);

    const same = healthy({ id: "c", title: "丙", tags: ["营收"], content: "营收 100 万。" });
    expect(findConflictSuspects([a, same])).toHaveLength(0);
  });

  it("标题 / 外部剪藏元信息 / 日期标题 / 围栏代码不制造假矛盾", () => {
    const headingPair = findConflictSuspects([
      healthy({ id: "a", tags: ["上下文"], content: "# 上下文系统\n\n定价采用分层方案。" }),
      healthy({ id: "b", tags: ["上下文"], content: "# 上下文系统\n\n本系统不使用上下文快照。" }),
    ]);
    expect(headingPair).toHaveLength(0);

    const clipPair = findConflictSuspects([
      healthy({
        id: "a",
        tags: ["剪藏"],
        content:
          "> 外部剪藏 · [原文](https://example.com/post/769001) · 2026-12-05\n\n正文甲。",
      }),
      healthy({
        id: "b",
        tags: ["剪藏"],
        content:
          "> 外部剪藏 · [原文](https://example.com/post/769002) · 2026-12-04\n\n正文乙。",
      }),
    ]);
    expect(clipPair).toHaveLength(0);

    const reportPair = findConflictSuspects([
      healthy({ id: "a", tags: ["体检"], content: "# 体检报告 2026-12-06\n\n正文一。" }),
      healthy({ id: "b", tags: ["体检"], content: "# 体检报告 2026-12-03\n\n正文二。" }),
    ]);
    expect(reportPair).toHaveLength(0);

    const fencePair = findConflictSuspects([
      healthy({ id: "a", tags: ["代码"], content: "```\n营收 100 万\n```" }),
      healthy({ id: "b", tags: ["代码"], content: "```\n营收 200 万\n```" }),
    ]);
    expect(fencePair).toHaveLength(0);
  });

  it("主题页与自身来源文档、简报文档不参与矛盾比对", () => {
    const source = healthy({
      id: "src",
      title: "源文档",
      tags: ["定价"],
      content: "2024 年团队营收是 100 万。",
    });
    const topic = healthy({
      id: "topic",
      title: "定价主题",
      tags: ["定价"],
      docKind: "synthesis",
      sourceDocIds: ["src"],
      content: "2024 年团队营收是 200 万。",
    });
    expect(findConflictSuspects([source, topic])).toHaveLength(0);

    const brief = healthy({
      id: "brief_1",
      title: "今日上下文 2026-12-06",
      tags: ["定价", "简报"],
      content: "2024 年团队营收是 200 万。",
    });
    expect(findConflictSuspects([source, brief])).toHaveLength(0);
  });

  it("正文里的真实数值矛盾在带标题时仍能命中", () => {
    const suspects = findConflictSuspects([
      healthy({ id: "a", tags: ["营收"], content: "# 报告\n\n2024 年团队营收是 100 万。" }),
      healthy({ id: "b", tags: ["营收"], content: "# 报告\n\n2024 年团队营收是 200 万。" }),
    ]);
    expect(suspects).toHaveLength(1);
    expect(suspects[0].detail).toContain("100");
  });
});

describe("索引页人改冻结（P1-1）", () => {
  const content = "> 自动生成的索引\n";
  const hash = contentHash(content);

  it("哈希一致 → 不报；哈希不一致 → 报人工编辑", () => {
    const auto = healthy({ docKind: "index", content, derivedHash: hash });
    expect(indexManualReasons(auto)).toEqual([]);

    const edited = healthy({ docKind: "index", content: content + "\n我加了一行", derivedHash: hash });
    expect(indexManualReasons(edited)[0]).toContain("人工编辑");
  });

  it("没有 derivedHash 但有正文 → 旧页/人工页；空正文不报", () => {
    expect(indexManualReasons(healthy({ docKind: "index", content, derivedHash: "" }))).toHaveLength(1);
    expect(indexManualReasons(healthy({ docKind: "index", content: "", derivedHash: "" }))).toEqual([]);
    // 非索引页不参与
    expect(indexManualReasons(healthy({ docKind: "note", derivedHash: "" }))).toEqual([]);
  });
  it("索引页不参与孤立/语义/关系规则（派生目录不是待整理文档）", () => {
    const index = healthy({
      id: "idx",
      title: "知识库索引",
      docKind: "index",
      tags: [],
      shared: false,
      content: "- [[甲]]",
      derivedHash: "",
    });
    const peer = healthy({ id: "p", title: "甲", tags: [], content: "正文", shared: false });
    peer.sourceConversationId = "conv_1";
    const report = lintWiki([index, peer], new Set(["idx", "p"]));
    const kinds = report.issues.filter((issue) => issue.docId === "idx").map((issue) => issue.kind);
    expect(kinds).not.toContain("orphan");
    expect(kinds).not.toContain("semantic");
    expect(kinds).not.toContain("missing_link");
    // 索引页仍单独报"人工编辑/旧页"，这是设计内的提示。
    expect(kinds).toContain("index_manual");
  });
});

describe("主题页结构校验（P1-2）", () => {
  it("四个必备小节齐全 → 不报", () => {
    const content = TOPIC_PAGE_SECTIONS.map((heading) => `${heading}\n内容`).join("\n\n");
    expect(topicPageSchemaReasons(healthy({ docKind: "synthesis", content }))).toEqual([]);
  });

  it("缺小节 → 报出缺了哪些；普通文档不报", () => {
    const reasons = topicPageSchemaReasons(
      healthy({ docKind: "synthesis", content: "## 结论\n只有结论" }),
    );
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain("## 依据");
    expect(reasons[0]).toContain("## 相关主题");
    expect(topicPageSchemaReasons(healthy({ docKind: "note", content: "随便" }))).toEqual([]);
  });
});

describe("lintWiki 汇总", () => {
  it("各清单一次算完，checked 计数正确", () => {
    const existing = new Set(["doc_a"]);
    const report = lintWiki(
      [
        healthy({ id: "doc_1", tags: ["t1"], content: "正文一" }),
        healthy({ id: "doc_2", tags: [], shared: false, content: "正文二" }),
        healthy({ id: "doc_3", tags: ["t3"], semanticsStatus: "failed", content: "正文三" }),
        healthy({ id: "doc_4", tags: ["t4"], sourceDocIds: ["doc_a", "doc_gone"], content: "正文四" }),
        healthy({ id: "doc_5", tags: ["t5"], ghostLinkTitles: ["幽灵页"], content: "正文五" }),
        healthy({
          id: "doc_6",
          tags: ["t6"],
          docKind: "synthesis",
          sourceDocIds: [],
          content: "## 结论\n正文六\n\n## 依据\n[d1]\n\n## 待确认\n无\n\n## 相关主题\n无",
        }),
      ],
      existing,
    );
    expect(report.checked).toBe(6);
    expect(report.issues.map((i) => i.kind)).toEqual([
      "orphan", // doc_2
      "semantic", // doc_3
      "dangling_source", // doc_4
      "ghost_link", // doc_5
      "empty_topic", // doc_6
    ]);
    expect(report.issues[2].missingDocIds).toEqual(["doc_gone"]);
    // 生命周期分档要用分类快照：每条问题都带 docKind（见批 3 A4）。
    expect(report.issues[0].docKind).toBe("note");
    expect(report.issues[4].docKind).toBe("synthesis");
  });

  it("同一文档可同时中多条（孤立 + 引用失效并存）", () => {
    const report = lintWiki(
      [healthy({ id: "doc_1", tags: [], shared: false, sourceDocIds: ["doc_gone"] })],
      new Set<string>(),
    );
    expect(report.issues.map((i) => i.kind)).toEqual(["orphan", "dangling_source"]);
  });

  it("重复主题成对记账：两侧各一条，原因带对方标题与相似度", () => {
    const report = lintWiki(
      [
        healthy({ id: "doc_a", title: "定价策略", docKind: "synthesis", sourceDocIds: ["s1", "s2"] }),
        healthy({ id: "doc_b", title: "定价策略分析", docKind: "synthesis", sourceDocIds: ["s3", "s4"] }),
      ],
      new Set<string>(),
    );
    const dups = report.issues.filter((i) => i.kind === "duplicate_topic");
    expect(dups).toHaveLength(2);
    expect(dups[0].reasons[0]).toContain("《定价策略分析》");
    expect(dups[1].reasons[0]).toContain("《定价策略》");
    expect(dups[0].reasons[0]).toContain("仅按标题判断");
    // 成对问题带对端 id：签名按它区分，不靠解析原因文案。
    expect(dups[0].relatedDocId).toBe("doc_b");
    expect(dups[1].relatedDocId).toBe("doc_a");
  });

  it("来源 Jaccard 判据：同源不同名（事故原型）也报，原因是来源重合", () => {
    const report = lintWiki(
      [
        healthy({ id: "doc_a", title: "体检报告", docKind: "synthesis", sourceDocIds: ["d1", "d2", "d3"] }),
        healthy({ id: "doc_b", title: "孤立文档", docKind: "synthesis", sourceDocIds: ["d1", "d2", "d3"] }),
      ],
      new Set<string>(),
    );
    const dups = report.issues.filter((i) => i.kind === "duplicate_topic");
    expect(dups).toHaveLength(2);
    expect(dups[0].reasons[0]).toContain("来源重合 3 篇");
    expect(dups[0].relatedDocId).toBe("doc_b");
  });

  it("标签相同但来源不相交：不报重复（标签不是判据）", () => {
    const dups = findDuplicateTopics([
      healthy({
        id: "a",
        title: "定价策略",
        docKind: "synthesis",
        tags: ["定价"],
        sourceDocIds: ["s1", "s2", "s3"],
      }),
      healthy({
        id: "b",
        title: "团队协作",
        docKind: "synthesis",
        tags: ["定价"],
        sourceDocIds: ["t1", "t2", "t3"],
      }),
    ]);
    expect(dups).toHaveLength(0);
  });
});

describe("图片缺描述提示（P3）", () => {
  /** 主题页 + 两篇来源文档：imageStats 由调用方批量取数后填入。 */
  const topic = (stats: {
    s1?: { total: number; uncaptioned: number };
    s2?: { total: number; uncaptioned: number };
  }) =>
    lintWiki(
      [
        healthy({ id: "topic_1", docKind: "synthesis", sourceDocIds: ["s1", "s2"] }),
        healthy({ id: "s1", imageStats: stats.s1 }),
        healthy({ id: "s2", imageStats: stats.s2 }),
      ],
      new Set(["topic_1", "s1", "s2"]),
    );

  it("来源缺描述合计达到阈值才报（跨来源汇总）", () => {
    const below = topic({
      s1: { total: 2, uncaptioned: 1 },
      s2: { total: 3, uncaptioned: 1 },
    });
    expect(below.issues.some((issue) => issue.kind === "images_missing_caption")).toBe(false);

    const at = topic({
      s1: { total: 2, uncaptioned: 2 },
      s2: { total: 3, uncaptioned: 1 },
    });
    const issue = at.issues.find((item) => item.kind === "images_missing_caption");
    expect(issue?.docId).toBe("topic_1");
    expect(issue?.reasons[0]).toContain(`${MISSING_CAPTION_HINT_MIN} 张图还没有描述`);
  });

  it("普通笔记不报（只对主题页汇总来源）", () => {
    const report = lintWiki(
      [healthy({ id: "note_1", imageStats: { total: 5, uncaptioned: 5 } })],
      new Set(["note_1"]),
    );
    expect(report.issues.some((issue) => issue.kind === "images_missing_caption")).toBe(false);
  });
});

/**
 * 术语守卫：体检标签统一叫「孤立文档」，旧叫法不许再回来。
 *
 * 背景：2026-12-26 统一术语（旧称 → 孤立）。展示名只在
 * `LINT_ISSUE_KIND_LABELS` 一处定义，体检报告 / 问题清单页 / CLI 都消费它；
 * 但注释、文档与夹具里若写回旧词，会顺着提示词与报告漏到用户面前。
 *
 * 白名单：`verify/fixtures/retrieval-*`——其中旧词是**用户库里的真实标签与
 * 查询语料**（检索评测靠它命中真实文档），不是产品名称；库里数据改名后随
 * `pnpm eval:retrieval --save` 一起刷新。
 */
describe("术语守卫：孤立（旧称不再出现）", () => {
  // 旧术语用码点拼接，避免本文件自身命中下面的全库扫描。
  const LEGACY = "\u5b64\u513f";
  const ALLOWED = new Set([
    "verify/fixtures/retrieval-baseline.json",
    "verify/fixtures/retrieval-golden.input.ts",
  ]);

  it("体检标签用「孤立文档」", () => {
    expect(LINT_ISSUE_KIND_LABELS.orphan).toBe("孤立文档");
  });

  it("产品代码 / 文档 / 夹具里不再出现旧术语", () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const skipDirs = new Set(["node_modules", ".next", "migrations"]);
    const exts = /\.(ts|tsx|md|json)$/;
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!skipDirs.has(entry.name)) walk(full);
          continue;
        }
        if (!exts.test(entry.name)) continue;
        const rel = path.relative(root, full).split(path.sep).join("/");
        if (ALLOWED.has(rel)) continue;
        if (readFileSync(full, "utf8").includes(LEGACY)) hits.push(rel);
      }
    };
    for (const dir of ["src", "scripts", "docs", "verify"]) walk(path.join(root, dir));
    // 文件名按仓库里的真实大小写写：CI 跑在 Linux 上，`agents.md` 会 ENOENT。
    for (const file of ["AGENTS.md", "README.md"]) {
      if (readFileSync(path.join(root, file), "utf8").includes(LEGACY)) hits.push(file);
    }
    expect(hits).toEqual([]);
  });
});
