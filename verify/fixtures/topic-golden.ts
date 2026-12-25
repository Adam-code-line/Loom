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

export const TOPIC_GOLDEN_PROBES: TopicGoldenProbe[] = [
  {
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
