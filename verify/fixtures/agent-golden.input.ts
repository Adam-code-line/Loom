/**
 * Agent 离线评测夹具（批 4-C）。
 *
 * 只描述**输入**：文档集合、体检输入、简报输入、聚类输入、样例 Markdown。
 * 期望输出在 `agent-golden.snap.json`，由 `UPDATE_GOLDEN=1 pnpm verify -- agent-golden`
 * 生成 / 更新。固定日期，保证快照不随时间漂移。
 *
 * 改这里 = 换了评测样本；跑测试看到 diff 时先判断"是新行为还是回归"。
 */

import type { BriefChangedDoc, BriefConversation } from "../../src/lib/agent/precompute";
import type { ClusterDoc } from "../../src/lib/wiki/clustering";
import type { LintDocInput } from "../../src/lib/wiki/lint";

export const GOLDEN_DATE = "2026-12-24";

/** 覆盖孤立 / 语义缺失 / 引用失效 / 幽灵双链 / 重复主题页 / 缺失互链六类问题。 */
export const LINT_DOCS: LintDocInput[] = [
  {
    id: "doc-orphan",
    title: "没人引用的旧笔记",
    ownerId: "u1",
    inbox: false,
    docKind: "note",
    tags: [],
    sourceConversationId: null,
    sourceMessageIds: [],
    shared: false,
    semanticsStatus: "stale",
    semanticsHash: "",
    content: "# 旧笔记\n\n只有一句没整理完的话。",
    sourceDocIds: [],
    ghostLinkTitles: [],
  },
  {
    id: "doc-dangling",
    title: "引用了已删除来源的综述",
    ownerId: "u1",
    inbox: false,
    docKind: "note",
    tags: ["综述"],
    sourceConversationId: null,
    sourceMessageIds: [],
    shared: true,
    semanticsStatus: "ready",
    semanticsHash: "h1",
    content: "# 综述\n\n## 结论\n\n甲方案更稳。\n\n## 相关主题\n\n- 乙方案",
    sourceDocIds: ["doc-deleted"],
    ghostLinkTitles: ["不存在的页面"],
  },
  {
    id: "doc-topic-a",
    title: "AI 工程实践",
    ownerId: "u1",
    inbox: false,
    docKind: "topic",
    tags: ["ai", "主题页"],
    sourceConversationId: null,
    sourceMessageIds: [],
    shared: false,
    semanticsStatus: "ready",
    semanticsHash: "h2",
    content: "# AI 工程实践\n\n## 概述\n\n……\n\n## 相关主题\n\n- 别的主题",
    sourceDocIds: ["doc-orphan"],
    ghostLinkTitles: [],
  },
  {
    id: "doc-topic-b",
    title: "AI 工程实践",
    ownerId: "u1",
    inbox: false,
    docKind: "topic",
    tags: ["ai", "主题页"],
    sourceConversationId: null,
    sourceMessageIds: [],
    shared: false,
    semanticsStatus: "ready",
    semanticsHash: "h3",
    content: "# AI 工程实践\n\n## 概述\n\n另一份同名主题页。",
    sourceDocIds: ["doc-dangling"],
    ghostLinkTitles: [],
  },
  {
    id: "doc-inbox",
    title: "随手记：周末读的一篇论文",
    ownerId: "u1",
    inbox: true,
    docKind: "",
    tags: [],
    sourceConversationId: null,
    sourceMessageIds: [],
    shared: false,
    semanticsStatus: "pending",
    semanticsHash: "",
    content: "读了一篇关于检索增强的论文，还没整理。",
    sourceDocIds: [],
    ghostLinkTitles: [],
  },
];

export const BRIEF_CHANGED_DOCS: BriefChangedDoc[] = [
  {
    id: "doc-topic-a",
    title: "AI 工程实践",
    summary: "把散落的 AI 工程笔记收拢成一篇主题页，补充了评估与上线两节。",
    updatedAt: new Date("2026-12-24T02:00:00Z"),
  },
  {
    id: "doc-dangling",
    title: "引用了已删除来源的综述",
    summary: null,
    updatedAt: new Date("2026-12-23T09:30:00Z"),
  },
  {
    id: "doc-orphan",
    title: "没人引用的旧笔记",
    summary: "一句没整理完的话。",
    updatedAt: new Date("2026-12-23T01:10:00Z"),
  },
];

export const BRIEF_CONVERSATIONS: BriefConversation[] = [
  { title: "整理这周的 AI 笔记", updatedAt: new Date("2026-12-24T00:30:00Z") },
  { title: "体检报告怎么解读", updatedAt: new Date("2026-12-23T12:00:00Z") },
];

export const CLUSTER_DOCS: ClusterDoc[] = [
  { id: "d1", title: "RAG 检索评估", tags: ["rag", "评估"], updatedAt: 3 },
  { id: "d2", title: "RAG 切分策略", tags: ["rag"], updatedAt: 2 },
  { id: "d3", title: "RAG 重排实践", tags: ["rag", "重排"], updatedAt: 1 },
  { id: "d4", title: "AI 工程实践", tags: ["ai"], updatedAt: 4 },
  { id: "d5", title: "AI 评估方法", tags: ["ai"], updatedAt: 5 },
  { id: "d6", title: "AI 上线清单", tags: ["ai"], updatedAt: 6 },
  { id: "d7", title: "零散笔记", tags: ["杂记"], updatedAt: 7 },
];

/** 已有主题页覆盖 ai，未覆盖 rag。 */
export const SYNTHESIS_TAGS = ["ai", "主题页"];

export const SAMPLE_MARKDOWN = [
  "# 检索增强实践",
  "",
  "## 一、切分",
  "",
  "按语义段落切，短文档不切。",
  "",
  "### 1.1 重叠窗口",
  "",
  "重叠 10%–15%。",
  "",
  "## 二、检索",
  "",
  "混合检索优于单路向量。",
].join("\n");
