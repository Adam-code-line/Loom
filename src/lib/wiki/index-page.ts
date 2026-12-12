import { isIndexDoc } from "@/lib/documents/taxonomy";

import { contentHash } from "./content-hash";
import type {
  WikiDocLeafNode,
  WikiIndexTreeNode,
  WikiNavigationTree,
  WikiTopicTreeNode,
} from "./index-tree";

/**
 * 全局《知识库索引》快照（docs/04-知识区与Wiki/Wiki统一索引树方案.md §八、§9.3）。
 *
 * 快照是**统一索引树的只读输出**，不是目录的事实源：
 *   - 输入 = `loadWikiIndexTree` 建的同一棵树（索引 → 子索引 / 主题 → 来源文档）；
 *   - 输出 = 递归目录 + 稳定的 `/docs/<id>` 来源链接，供阅读、搜索、导出与 QUERY 使用；
 *   - 哈希 = 生成内容的 contentHash，供「人改即冻结」判据使用。
 *
 * 任何重建流程都不得从本页正文反推归属，也不覆盖普通索引页的用户正文。
 */

/** 索引页的固定标题（单页形态，P1 决策）。 */
export const INDEX_PAGE_TITLE = "知识库索引";

/**
 * 是不是全局《知识库索引》快照。
 *
 * 快照正文本身就是完整目录（索引 → 主题 → 来源），页面不应再渲染
 * 「本索引包含」之类的直接子节点目录，否则同一批子索引 / 主题会重复出现。
 * 普通索引页的正文是用户原文，目录仍由统一树单独提供。
 */
export function isIndexSnapshotDoc(doc: {
  docKind: string | null;
  title: string;
}): boolean {
  return isIndexDoc(doc) && doc.title === INDEX_PAGE_TITLE;
}

/** 只依赖统一树的输入，便于 verify 直接构造。 */
export interface IndexPageInput {
  navigation: WikiNavigationTree;
  /** 全库正式文档数（可选）：只影响概览行，不参与层级与排序。 */
  totalDocs?: number;
}

export interface IndexPageContent {
  title: string;
  content: string;
  /** 生成内容的哈希（写库时同时落 derivedHash）。 */
  hash: string;
  /** 本次收录的主题页 id（树先序，重建后用于统计/测试）。 */
  topicIds: string[];
}

/** 日期只到天，索引页不需要精确时间。 */
function formatDate(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 标题里的 `[ ] | #` 会破坏 `[[双链]]` / Markdown 链接语法：换成全角。
 * 与 `wiki-links.ts` 的渲染转义同一思路。
 */
function linkSafeTitle(title: string): string {
  return title
    .replace(/\[/g, "［")
    .replace(/\]/g, "］")
    .replace(/\|/g, "｜")
    .replace(/#/g, "＃")
    .trim();
}

function topicLine(topic: WikiTopicTreeNode, indent: string): string {
  const title = linkSafeTitle(topic.title) || "未命名主题";
  const meta = [`${topic.sourceCount} 篇来源`, `更新于 ${formatDate(topic.updatedAt)}`];
  const lead = topic.summary.trim();
  return `${indent}- [[${title}]]${lead ? ` — ${lead}` : ""}（${meta.join(" · ")}）`;
}

/**
 * 来源文档用 `/docs/<id>` 而不是 `[[标题]]`：
 * 标题可能重名或改写，id 才是稳定地址（§9.3 的契约测试锁定这一点）。
 */
function sourceLine(doc: WikiDocLeafNode, indent: string): string {
  const title = linkSafeTitle(doc.title) || "未命名文档";
  return `${indent}- [${title}](/docs/${doc.id})`;
}

/** 主题 + 主展开位置的来源文档（来源清单仍以 `sourceDocIds` 为准）。 */
function renderTopic(topic: WikiTopicTreeNode, depth: number, lines: string[]): void {
  const indent = "  ".repeat(depth);
  lines.push(topicLine(topic, indent));
  for (const doc of topic.children) {
    lines.push(sourceLine(doc, "  ".repeat(depth + 1)));
    // 被其他主题共享的来源只画一次，但把归属交代清楚。
    if (doc.alsoIn.length > 0) {
      lines.push(
        `${"  ".repeat(depth + 2)}> 也属于 ${doc.alsoIn
          .map((ref) => `[[${linkSafeTitle(ref.title) || "未命名主题"}]]`)
          .join("、")}`,
      );
    }
  }
}

/** 索引递归：`##` 起步，子索引降一级；主题与来源跟在各自索引下面。 */
function renderIndex(node: WikiIndexTreeNode, depth: number, lines: string[]): void {
  const heading = "#".repeat(Math.min(2 + depth, 6));
  lines.push(`${heading} ${linkSafeTitle(node.title) || "未命名索引"}（${node.recursiveTopicCount} 个主题）`, "");
  for (const child of node.children) {
    if (child.kind === "topic") renderTopic(child, 0, lines);
    else renderIndex(child, depth + 1, lines);
  }
  lines.push("");
}

function collectTopicIds(navigation: WikiNavigationTree): string[] {
  const ids: string[] = [];
  const walk = (nodes: readonly (WikiIndexTreeNode | WikiTopicTreeNode)[]): void => {
    for (const node of nodes) {
      if (node.kind === "topic") ids.push(node.id);
      else walk(node.children);
    }
  };
  walk(navigation.roots);
  for (const topic of navigation.unplacedTopics) ids.push(topic.id);
  return ids;
}

/**
 * 生成索引页正文。
 *
 * 顺序完全沿用统一树（index → 子索引 / 主题 → 来源），
 * 保证同一棵树永远生成同一份内容（可哈希、幂等）。
 */
export function buildIndexPage(input: IndexPageInput): IndexPageContent {
  const { navigation } = input;
  const { stats } = navigation;
  const lines: string[] = [
    "> 本页由 Loom 自动维护：索引与主题增删改后会重新生成。手动编辑后自动维护会暂停。",
    "",
  ];

  if (stats.topicCount === 0) {
    lines.push("还没有主题页。去 Wiki 首页挑一个待编译的主题，或在对话里让 AI 整理一篇。");
  } else {
    // 来源记录会跨主题重复（同一篇文档可以被多篇主题引用），与「覆盖文档」
    // （去重后的强归属）分开写，两个数字才不会互相打脸。
    lines.push(
      `共 ${stats.indexCount} 个索引 · ${stats.topicCount} 个主题 · 来源记录 ${stats.sourceRecords} 篇 · 覆盖 ${stats.coveredDocs}` +
        (typeof input.totalDocs === "number" ? ` / ${input.totalDocs}` : "") +
        " 篇文档",
      "",
    );

    for (const root of navigation.roots) renderIndex(root, 0, lines);

    if (navigation.unplacedTopics.length > 0) {
      lines.push(`## 未归入索引（${navigation.unplacedTopics.length}）`, "");
      for (const topic of navigation.unplacedTopics) renderTopic(topic, 0, lines);
      lines.push("");
    }
  }

  const content = lines.join("\n").trimEnd() + "\n";
  return {
    title: INDEX_PAGE_TITLE,
    content,
    hash: contentHash(content),
    topicIds: collectTopicIds(navigation),
  };
}
