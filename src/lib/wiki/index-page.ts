import { contentHash } from "./content-hash";
import type { TopicCard, TopicIndex } from "./topics";

/**
 * 索引页生成（Wiki 能力补强 P1-1，纯函数，零 IO）。
 *
 * 原版 LLM Wiki 每次 INGEST 都更新 `index.md`；Loom 之前只有 `docKind="index"`
 * 这个标签，没有任何生成逻辑。这里把索引页做成**派生文档**：
 *   - 输入 = `buildTopicIndex` 的主题卡与分类（与 Wiki 首页同一口径）；
 *   - 输出 = 一篇给人看的目录（分类 → `[[主题页]]` + 导语 + 来源数）；
 *   - 哈希 = 生成内容的 contentHash，供「人改即冻结」判据使用。
 *
 * 不写 id、不写相对路径：索引页用的是用户语言，标题变了重新生成即可。
 */

/** 索引页的固定标题（单页形态，P1 决策）。 */
export const INDEX_PAGE_TITLE = "知识库索引";

/** 只依赖主题派生层的最小输入，便于 verify 直接构造。 */
export type IndexPageInput = Pick<TopicIndex, "topics" | "categories" | "stats">;

export interface IndexPageContent {
  title: string;
  content: string;
  /** 生成内容的哈希（写库时同时落 derivedHash）。 */
  hash: string;
  /** 本次收录的主题页 id（重建后用于统计/测试）。 */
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
 * 标题里的 `[ ] | #` 会破坏 `[[双链]]` 语法：换成全角，显示差异可忽略。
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

function topicLine(topic: TopicCard): string {
  const title = linkSafeTitle(topic.title) || "未命名主题";
  const meta = [`${topic.sourceCount} 篇来源`, `更新于 ${formatDate(topic.updatedAt)}`];
  const lead = topic.lead.trim();
  return `- [[${title}]]${lead ? ` — ${lead}` : ""}（${meta.join(" · ")}）`;
}

/**
 * 生成索引页正文。
 *
 * 分类顺序沿用 `TopicIndex.categories`（已排序、未分类置底）；
 * 分类内按标题字典序，保证同一主题集合永远生成同一份内容（可哈希、幂等）。
 */
export function buildIndexPage(input: IndexPageInput): IndexPageContent {
  const topicById = new Map(input.topics.map((topic) => [topic.id, topic]));
  const lines: string[] = [
    "> 本页由 Loom 自动维护：主题页增删改后会重新生成。手动编辑后自动维护会暂停。",
    "",
  ];

  if (input.topics.length === 0) {
    lines.push("还没有主题页。去 Wiki 首页挑一个待编译的主题，或在对话里让 AI 整理一篇。");
  } else {
    const { stats } = input;
    // 来源记录会跨主题重复（同一篇文档可以是一篇长文的来源，也可以被多篇主题页引用），
    // 与「覆盖文档」（去重后的强归属）分开写，两个数字才不会互相打脸。
    const sourceRecords = input.topics.reduce((sum, topic) => sum + topic.sourceCount, 0);
    lines.push(
      `共 ${stats.topicCount} 个主题 · 来源记录 ${sourceRecords} 篇 · 覆盖 ${stats.coveredDocs} / ${stats.totalDocs} 篇文档` +
        (stats.pendingMergeDocs > 0 ? ` · 待并入 ${stats.pendingMergeDocs} 篇` : "") +
        (stats.lastCompiledAt ? ` · 最近编译 ${formatDate(stats.lastCompiledAt)}` : ""),
      "",
    );
    for (const category of input.categories) {
      const topics = category.topicIds
        .map((id) => topicById.get(id))
        .filter((topic): topic is TopicCard => Boolean(topic))
        .sort((a, b) => a.title.localeCompare(b.title, "zh"));
      if (topics.length === 0) continue;
      lines.push(`## ${category.name}（${topics.length}）`, "");
      for (const topic of topics) lines.push(topicLine(topic));
      lines.push("");
    }
  }

  const content = lines.join("\n").trimEnd() + "\n";
  return {
    title: INDEX_PAGE_TITLE,
    content,
    hash: contentHash(content),
    topicIds: input.topics.map((topic) => topic.id),
  };
}
