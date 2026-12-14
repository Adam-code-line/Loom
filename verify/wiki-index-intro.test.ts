/**
 * 分区导语自动生成（docs/04-知识区与Wiki/索引导语自动生成.md）的回归。
 *
 * 只测纯函数（不调 LLM、不连库）：
 *   - collectIndexIntroContext：子树主题按树序收集、直接子索引、主题上限；
 *   - buildIndexIntroMessages：分区标题 / 主题数 / 子索引 / 摘要截断进提示词；
 *   - parseIndexIntroResponse：围栏、前缀、引号、多行、过短、过长截断。
 */
import { check } from "./_harness";

import {
  buildIndexIntroMessages,
  collectIndexIntroContext,
  parseIndexIntroResponse,
  type IndexIntroTreeNode,
} from "../src/lib/wiki/index-intro";

const topic = (title: string, sourceCount: number, summary = ""): IndexIntroTreeNode => ({
  kind: "topic",
  title,
  sourceCount,
  summary,
});

type IndexNode = Extract<IndexIntroTreeNode, { kind: "index" }>;

const index = (
  title: string,
  children: IndexIntroTreeNode[],
  recursiveTopicCount: number,
): IndexNode => ({
  kind: "index",
  title,
  children,
  recursiveTopicCount,
});

const ROOT = index(
  "技术",
  [
    topic("深链", 2, "深度链接的状态恢复"),
    index("前端", [topic("CSS", 1, "布局与主题")], 1),
    index("后端", [topic("SQL", 3, "")], 1),
  ],
  3,
);

/* ---------------- collectIndexIntroContext ---------------- */

const ctx = collectIndexIntroContext(ROOT);
check("分区标题与主题数来自根节点", ctx.title === "技术" && ctx.topicCount === 3);
check(
  "直接子索引只取第一层",
  ctx.childIndexes.join(",") === "前端,后端",
  `实际：${ctx.childIndexes.join(",")}`,
);
check(
  "子树主题按树序收集",
  ctx.topics.map((item) => item.title).join(",") === "深链,CSS,SQL",
  `实际：${ctx.topics.map((item) => item.title).join(",")}`,
);
check(
  "主题带上来源数与摘要",
  ctx.topics[1].sourceCount === 1 && ctx.topics[1].summary === "布局与主题",
);
check(
  "主题收集有上限",
  collectIndexIntroContext(ROOT, 2).topics.length === 2,
);

/* ---------------- buildIndexIntroMessages ---------------- */

const longSummary = "长".repeat(100);
const messages = buildIndexIntroMessages(
  collectIndexIntroContext(index("技术", [topic("长文", 1, longSummary)], 1)),
);
const userText = messages[1].content;
check(
  "系统提示给出字数与平实要求",
  messages[0].role === "system" && messages[0].content.includes("120 字"),
);
check(
  "用户消息带分区、主题数与主题清单",
  userText.includes("分区：技术") && userText.includes("主题数：1") && userText.includes("- 长文（1 篇）"),
  userText,
);
check(
  "主题摘要进提示词前截断到 80 字",
  userText.includes(`${"长".repeat(80)}…`) && !userText.includes("长".repeat(81)),
);

/* ---------------- parseIndexIntroResponse ---------------- */

const fenced = parseIndexIntroResponse("```markdown\n技术分区收录深链、前端与后端。\n```");
check("剥掉围栏", fenced === "技术分区收录深链、前端与后端。", `实际：${fenced}`);

const prefixed = parseIndexIntroResponse("导语：「这里是技术分区。」");
check("剥掉前缀与包裹引号", prefixed === "这里是技术分区。", `实际：${prefixed}`);

const multiline = parseIndexIntroResponse("第一句。\n\n第二句。");
check("多行压成单行", multiline === "第一句。 第二句。", `实际：${multiline}`);

check("过短视为未生成", parseIndexIntroResponse("  好的  ") === null);
check("空串视为未生成", parseIndexIntroResponse("") === null);

const long = parseIndexIntroResponse("长".repeat(200));
check(
  "过长截断到 160 字并加省略号",
  long !== null && long.length === 161 && long.endsWith("…"),
  `实际长度：${long?.length}`,
);
