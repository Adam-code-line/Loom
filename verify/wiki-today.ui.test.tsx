/**
 * 今日上下文卡片回归（docs/04-知识区与Wiki/今日上下文重构方案.md §5.2 P2）。
 *
 * 锁用户可见的三件事：
 *   1. 状态不同，首屏内容不同（cold_start / quiet / ready）；
 *   2. 动作卡与接着问的跳转各自指向处理现场；
 *   3. 变化行与动作上限的诚实标注。
 *
 * 用静态渲染（服务端组件，无交互状态），只断言 HTML 里的文案与链接。
 *
 * 跑法：pnpm verify -- wiki-today
 */
import { renderToStaticMarkup } from "react-dom/server";
import { vi } from "vitest";

vi.mock("next/link", async () => {
  const React = await import("react");
  return {
    default: ({
      children,
      href,
      ...props
    }: {
      children: React.ReactNode;
      href: string;
    }) => React.createElement("a", { href, ...props }, children),
  };
});

// 两个入库入口是客户端弹窗（Radix / 拖拽），这里只验证卡片是否把入口摆出来了。
vi.mock("@/components/wiki/WikiImport", async () => {
  const React = await import("react");
  return { WikiImportButton: () => React.createElement("button", null, "导入 Markdown") };
});
vi.mock("@/components/wiki/WikiClip", async () => {
  const React = await import("react");
  return { WikiClipButton: () => React.createElement("button", null, "剪藏网页") };
});

import { WikiToday } from "../src/components/wiki/WikiToday";
import type { TodayDigest } from "../src/lib/today/digest";

import { check } from "./_harness";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

const days = (
  counts: number[],
  items: Record<number, TodayDigest["activity"]["days"][number]["items"]> = {},
): TodayDigest["activity"]["days"] =>
  counts.map((count, index) => ({
    key: `2026-12-${20 + index}`,
    label: `12-${20 + index}`,
    weekday: WEEKDAYS[index],
    count,
    items: items[index] ?? [],
  }));

const readyDigest: TodayDigest = {
  state: "ready",
  dateLabel: "12-26",
  verdict: { text: "今天 3 条提案待签收、2 份草稿待整理。", source: "template" },
  actions: [
    { kind: "pending_proposals", count: 3 },
    { kind: "inbox_drafts", count: 2 },
    { kind: "stale_topics", count: 1 },
  ],
  remainingActionKinds: 1,
  activity: {
    recentCount: 4,
    days: days([0, 1, 0, 2, 0, 0, 1], {
      6: [
        { id: "u1", level: "doc", title: "会议纪要", kindLabel: "编辑文档", summary: "" },
      ],
      3: [
        { id: "u2", level: "topic", title: "排期与里程碑", kindLabel: "编译主题页", summary: "" },
        { id: "u3", level: "doc", title: "旧稿", kindLabel: "编辑文档", summary: "" },
      ],
    }),
    byLevel: { topic: 2, doc: 5, index: 1 },
    truncated: false,
    source: "wiki_update",
  },
  followUps: ["把最近更新的文档串一下，有哪些新结论？", "收件箱里的草稿该怎么归类？"],
  brief: { state: "doc", docId: "doc-1", isToday: true, timeLabel: "2 小时前" },
  indexTruncated: false,
};

const render = (digest: TodayDigest) => renderToStaticMarkup(<WikiToday digest={digest} />);

const readyHtml = render(readyDigest);

check(
  "ready：渲染总评与三个动作计数",
  readyHtml.includes("今天 3 条提案待签收") &&
    readyHtml.includes("3") &&
    readyHtml.includes("条提案待签收"),
);

check(
  "ready：动作卡各自指向处理现场（签收 / 对话整理 / 重新编译）",
  readyHtml.includes('href="/today?view=all#review"') &&
    readyHtml.includes('href="/c/new?q='),
);

check(
  "ready：变化行给出 7 天总量与三级计数",
  readyHtml.includes("近 7 天 4 处更新") &&
    readyHtml.includes("主题 2") &&
    readyHtml.includes("文档 5") &&
    readyHtml.includes("索引 1"),
);

check(
  "ready：7 根柱子都是链接，点了去「最近更改」并按这一天筛选",
  (readyHtml.match(/href="\/docs\/wiki\/updates\?day=2026-12-2[0-6]"/g) ?? []).length === 7 &&
    readyHtml.includes('aria-label="12-26 有 1 处更新，查看当天更新"'),
);

check(
  "ready：柱子悬浮层列出当天真实条目（复用更新读模型）与截断提示",
  readyHtml.includes("会议纪要") &&
    readyHtml.includes("编辑文档") &&
    readyHtml.includes("排期与里程碑"),
);

check(
  "ready：没有更新的日子保留矮柱占位（不出现空缺口）",
  (readyHtml.match(/aria-label="12-2[0-6] 有 0 处更新，查看当天更新"/g) ?? []).length === 4 &&
    readyHtml.includes("bg-foreground/15"),
);

check(
  "ready：超过动作上限的类别被诚实标注",
  readyHtml.includes("还有 1 类待处理事项"),
);

check(
  "ready：接着问带问题文案且跳到新对话",
  readyHtml.includes("接着问") &&
    readyHtml.includes("把最近更新的文档串一下") &&
    (readyHtml.match(/href="\/c\/new\?q=/g) ?? []).length >= 2,
);

check(
  "ready：页脚有完整简报入口",
  readyHtml.includes('href="/docs/doc-1"') && readyHtml.includes("完整简报"),
);

const coldDigest: TodayDigest = {
  ...readyDigest,
  state: "cold_start",
  verdict: { text: "今天没有新的变化。", source: "template" },
  actions: [],
  remainingActionKinds: 0,
  activity: {
    recentCount: 0,
    days: days([0, 0, 0, 0, 0, 0, 0]),
    byLevel: { topic: 0, doc: 0, index: 0 },
    truncated: false,
    source: "document",
  },
  followUps: ["这个知识库现在最缺什么？", "帮我回顾一下最近整理的主题。"],
  brief: { state: "empty" },
};
const coldHtml = render(coldDigest);

check(
  "cold_start：三个既有入库入口都在（导入 / 剪藏 / 起步主题）",
  coldHtml.includes("导入 Markdown") &&
    coldHtml.includes("剪藏网页") &&
    coldHtml.includes("让 AI 起草主题页"),
);

check(
  "cold_start：不展示动作与变化行（还没东西可做）",
  !coldHtml.includes("还有 1 类待处理") && !coldHtml.includes("近 7 天"),
);

const quietHtml = render({
  ...readyDigest,
  state: "quiet",
  verdict: { text: "今天没有新的变化。", source: "template" },
  actions: [],
  remainingActionKinds: 0,
  activity: {
    recentCount: 0,
    days: days([0, 0, 0, 0, 0, 0, 0]),
    byLevel: { topic: 0, doc: 0, index: 0 },
    truncated: false,
    source: "wiki_update",
  },
});

check(
  "quiet：徽标写明「今天没有变化」，且不留动作区",
  quietHtml.includes("今天没有变化") && !quietHtml.includes("条提案待签收"),
);

const issuesHtml = render({
  ...readyDigest,
  actions: [{ kind: "wiki_issues", count: 2 }],
  remainingActionKinds: 0,
});
check(
  "体检问题动作跳 /docs/wiki/issues",
  issuesHtml.includes('href="/docs/wiki/issues"') && issuesHtml.includes("个体检问题待处理"),
);
