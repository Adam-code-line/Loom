import type { TopicCandidate } from "../../src/lib/wiki/topic-duplication";
import type { ClusterLabel, TopicPairLabel } from "../../src/lib/wiki/topic-eval";

/**
 * 主题页判重的黄金集（`pnpm eval:topics` 与 `verify/topic-duplication.test.ts` 共用）。
 *
 * 来源：2026-12-25 真实事故（同三份体检报告编译成《体检报告》与《孤儿文档》两篇）
 * 加上边界样本——同标签不同来源、低重合、巨页吞并、待签收提案、未转正草稿。
 * 只放纯数据，判据与算分在 `lib/wiki/topic-duplication.ts` / `topic-eval.ts`。
 */

export interface TopicGoldenPage {
  id: string;
  title: string;
  sources: string[];
  tags?: string[];
}

export const TOPIC_GOLDEN_PAGES: TopicGoldenPage[] = [
  // 事故原型：同一批体检报告被写成两篇（标题毫不相似）。
  { id: "p1", title: "体检报告", sources: ["d1", "d2", "d3"], tags: ["体检"] },
  { id: "p2", title: "孤儿文档", sources: ["d1", "d2", "d3"], tags: ["孤儿文档"] },
  // 同标签、来源只重合 2 篇：合法共存（不应判重）。
  { id: "p3", title: "体检报告 2026-12-23", sources: ["d1", "d2", "d4"], tags: ["体检"] },
  // 渠道：Jaccard 恰为 0.8（4 篇交集 / 5 篇并集）——阈值边界。
  { id: "p4", title: "渠道管理", sources: ["x1", "x2", "x3", "x4", "x5"], tags: ["渠道"] },
  { id: "p5", title: "渠道策略", sources: ["x1", "x2", "x3", "x4"], tags: ["渠道策略"] },
  // 同标签、来源不相交：合法的两篇（标签绝不能当判据）。
  { id: "p6", title: "定价策略", sources: ["y1", "y2", "y3"], tags: ["定价"] },
  { id: "p7", title: "团队协作", sources: ["z1", "z2", "z3"], tags: ["定价"] },
  // 大集合小交集：2 篇重合但 Jaccard 只有 0.4（不应判重）。
  { id: "p8", title: "年度总结", sources: ["w1", "w2", "w3", "w4", "w5"], tags: ["年度"] },
  { id: "p9", title: "年度总结 2026", sources: ["w1", "w2"], tags: ["年度"] },
  // 覆盖判定的「可并入页」：簇 d1..d4 全部被声明。
  { id: "p10", title: "体检汇总", sources: ["d1", "d2", "d3", "d4", "d5"], tags: ["体检"] },
];

/** 成对标注：duplicate = 应判重；distinct = 合法共存（误报记为 FP）。 */
export const TOPIC_GOLDEN_PAIRS: TopicPairLabel[] = [
  { a: "p1", b: "p2", label: "duplicate", note: "事故原型：同源不同名（Jaccard 1.00）" },
  { a: "p4", b: "p5", label: "duplicate", note: "阈值边界：Jaccard 恰为 0.80" },
  { a: "p1", b: "p3", label: "distinct", note: "同标签、只重 2 篇（Jaccard 0.50）" },
  { a: "p6", b: "p7", label: "distinct", note: "同标签、来源完全不相交" },
  { a: "p8", b: "p9", label: "distinct", note: "大集合小交集（Jaccard 0.40）" },
];

/** 簇判定用例（expected 与 planClusterAction 的 action 对齐）。 */
export interface TopicGoldenCluster extends ClusterLabel {
  candidates: TopicCandidate[];
}

export const TOPIC_GOLDEN_CLUSTERS: TopicGoldenCluster[] = [
  {
    id: "c1",
    name: "已完全覆盖",
    docs: ["d1", "d2", "d3"],
    expected: "covered",
    note: "来源完全一致 → 无需动作",
    candidates: [{ id: "p1", title: "体检报告", kind: "page", sources: ["d1", "d2", "d3"], tags: ["体检"] }],
  },
  {
    id: "c2",
    name: "可并入的已落库页",
    docs: ["d1", "d2", "d3", "d4", "m8"],
    expected: "merge",
    note: "簇内 80% 被声明、页面只多出 1 篇 → 并入（并列出未声明的 m8）",
    candidates: [
      { id: "p10", title: "体检汇总", kind: "page", sources: ["d1", "d2", "d3", "d4", "d5"], tags: ["体检"] },
    ],
  },
  {
    id: "c3",
    name: "待签收提案",
    docs: ["d1", "d2", "d3", "d4"],
    expected: "pending",
    note: "准主题页参与判定 → 等签收，不新建",
    candidates: [
      { id: "prop1", title: "体检汇编", kind: "proposal", sources: ["d1", "d2", "d3", "d4", "d5"] },
    ],
  },
  {
    id: "c4",
    name: "来源无关",
    docs: ["k1", "k2", "k3"],
    expected: "new",
    note: "没有候选命中 → 只能新建",
    candidates: [{ id: "p1", title: "体检报告", kind: "page", sources: ["d1", "d2", "d3"], tags: ["体检"] }],
  },
  {
    id: "c5",
    name: "巨页保护",
    docs: ["d1", "d2", "d3"],
    expected: "new",
    note: "10 来源的页包含簇全部文档，但超过 3 倍上限 → 不吞并",
    candidates: [
      {
        id: "mega",
        title: "体检大全",
        kind: "page",
        sources: ["d1", "d2", "d3", "m1", "m2", "m3", "m4", "m5", "m6", "m7"],
        tags: ["体检"],
      },
    ],
  },
  {
    id: "c6",
    name: "小交集",
    docs: ["d1", "d2", "d3"],
    expected: "new",
    note: "只重 1 篇（交集 < 2）→ 不算覆盖",
    candidates: [{ id: "p11", title: "体检与作息", kind: "page", sources: ["d1", "d9"] }],
  },
  {
    id: "c7",
    name: "未转正草稿",
    docs: ["d1", "d2", "d3"],
    expected: "pending",
    note: "同源草稿待转正 → 等它，不另建",
    candidates: [{ id: "draft1", title: "体检草稿", kind: "draft", sources: ["d1", "d2", "d3"] }],
  },
  {
    id: "c8",
    name: "仅同标签",
    docs: ["y1", "y2", "y3"],
    expected: "new",
    note: "同标签但来源不相交 → 结论仍是新建（标签只作辅助展示）",
    candidates: [{ id: "p7", title: "团队协作", kind: "page", sources: ["z1", "z2", "z3"], tags: ["定价"] }],
  },
];

/** 签收闸用例：新建请求撞上哪篇（null = 允许新建）。 */
export interface TopicGoldenProbe {
  id: string;
  title: string;
  sources: string[];
  expectTarget: string | null;
  note: string;
}

export const TOPIC_GOLDEN_PROBES: TopicGoldenProbe[] = [  {
    id: "g1",
    title: "体检报告（更新）",
    sources: ["d1", "d2", "d3"],
    expectTarget: "p1",
    note: "同源 + 标题更像 → 命中《体检报告》",
  },
  {
    id: "g2",
    title: "复盘",
    sources: ["w1", "w2", "w3", "w4", "w5"],
    expectTarget: "p8",
    note: "标题毫不相似，但来源完全一致 → 命中《年度总结》",
  },
  {
    id: "g3",
    title: "全新主题",
    sources: ["q1", "q2", "q3"],
    expectTarget: null,
    note: "来源无关、标题无关 → 允许新建",
  },
];

/* ------------------------------ 合并器（P1） ------------------------------ */

/**
 * 合并器黄金用例（`pnpm eval:topics` 与 `verify/merge-topics.test.ts` 共用）。
 *
 * 每条用例给一对主题页正文，断言合并结果的四条硬约束：
 *   1. 四节齐全且**不重复二级标题**（否则直接触发 page_schema 体检）；
 *   2. 段落级去重（同一段只出现一次）；
 *   3. 矛盾段落保留并写「待确认」；
 *   4. 「并入自《X》」锚点只写一次。
 */
export interface TopicGoldenMerge {
  id: string;
  name: string;
  canonical: string;
  merged: string;
  mergedTitle: string;
  expect: {
    /** 合并后必须包含的片段。 */
    includes: string[];
    /** 合并后必须**恰好出现一次**的片段（去重 / 不重复标题）。 */
    once: string[];
    /** 合并后不得出现的片段（被并页的 H1 / 未识别二级标题）。 */
    excludes?: string[];
    /** 期望的「待确认」标记条数。 */
    conflicts?: number;
    /** 至少追加的段落数。 */
    minAppended?: number;
  };
  note: string;
}

export const TOPIC_GOLDEN_MERGES: TopicGoldenMerge[] = [
  {
    id: "m1",
    name: "补齐缺失小节",
    canonical: [
      "# 体检报告",
      "",
      "## 结论",
      "",
      "血脂偏高，需要调整饮食。",
      "",
      "## 依据",
      "",
      "- 报告 doc_d1 显示总胆固醇偏高",
      "",
      "## 相关主题",
      "",
      "- [[养生]]",
    ].join("\n"),
    merged: [
      "# 孤儿文档",
      "",
      "## 结论",
      "",
      "血脂偏高，需要调整饮食。",
      "",
      "## 依据",
      "",
      "- 报告 doc_d1 显示总胆固醇偏高",
      "",
      "- 报告 doc_d2 显示睡眠不足影响代谢",
      "",
      "## 待确认",
      "",
      "- 是否需要药物干预待医生确认",
    ].join("\n"),
    mergedTitle: "孤儿文档",
    expect: {
      includes: [
        "## 待确认",
        "> 并入自《孤儿文档》（2026-12-25）",
        "报告 doc_d2 显示睡眠不足影响代谢",
      ],
      once: ["血脂偏高，需要调整饮食。", "报告 doc_d1 显示总胆固醇偏高", "> 并入自《孤儿文档》"],
      excludes: ["# 孤儿文档"],
      minAppended: 2,
    },
    note: "缺 待确认 小节被补齐；完全相同的结论段与依据段不重复",
  },
  {
    id: "m2",
    name: "数值矛盾保留待确认",
    canonical: ["## 依据", "", "体检报告显示总胆固醇 5.2 mmol/L，建议减少油腻饮食并增加运动。"].join(
      "\n",
    ),
    merged: ["## 依据", "", "体检报告显示总胆固醇 6.8 mmol/L，建议减少油腻饮食并增加运动。"].join(
      "\n",
    ),
    mergedTitle: "体检复盘",
    expect: {
      includes: ["待确认", "6.8 mmol/L"],
      once: ["待确认"],
      conflicts: 1,
      minAppended: 1,
    },
    note: "词面高度重合但数值不一致 → 保留新说法并标「待确认」，不覆盖旧结论",
  },
  {
    id: "m3",
    name: "其它小节折进依据",
    canonical: ["## 结论", "", "结论 A：血脂偏高需调整饮食。", "", "## 依据", "", "- 依据 A"].join("\n"),
    merged: ["## 背景", "", "这是 2026 年的年度体检。", "", "## 结论", "", "睡眠不足影响代谢。"].join("\n"),
    mergedTitle: "旧页",
    expect: {
      includes: ["**背景**", "这是 2026 年的年度体检。", "睡眠不足影响代谢。"],
      once: ["## 结论"],
      excludes: ["## 背景"],
      minAppended: 2,
    },
    note: "未识别二级标题不新增（否则 page_schema 体检报未知结构），折进「依据」",
  },
  {
    id: "m4",
    name: "canonical 缺导语时借用被并页导语",
    canonical: ["## 结论", "", "结论 A：血脂偏高需调整饮食。"].join("\n"),
    merged: ["# 旧页标题", "", "## 结论", "", "睡眠不足影响代谢。"].join("\n"),
    mergedTitle: "旧页",
    expect: {
      includes: ["# 旧页标题", "睡眠不足影响代谢。", "结论 A：血脂偏高需调整饮食。"],
      once: ["# 旧页标题"],
      minAppended: 1,
    },
    note: "导语只在 canonical 为空时借用，且不重复",
  },
];
