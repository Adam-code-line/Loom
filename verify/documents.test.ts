/**
 * 文档系统的「定稿」逻辑自检（纯函数，不需要数据库 / 浏览器）。
 *
 *   npx vitest run verify/documents.test.ts
 *
 * 覆盖（对应 docs/03-文档系统与协作/文档系统方案.md §10 的前三条，外加拼装的关键副作用）：
 *   1. 标题推断：heading → 首行 → 会话标题兜底，超长截断
 *   2. 带不带提问：默认带（引用块），显式关掉就只存回答
 *   3. **提问里的围栏被转义**：不能让"用户贴的 ```chart"变成文档里的真块
 *   4. 定稿不丢东西：块序列与原文一致；坏围栏原样保留并退化成 markdown（不抛错）
 *   5. Inbox 追加：按 messageId 去重，重复点不灌两遍
 *   6. 映射层：blocks 派生、摘要截断、块数统计
 */
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import type { DocumentRow } from "../src/lib/db-mappers";
import { docWriteData, toDocSummary } from "../src/lib/db-mappers";
import {
  appendSection,
  composeConversationDraft,
  composeDraft,
  conversationSection,
  escapeFences,
  mergeIntoDoc,
  titleFromAnswer,
} from "../src/lib/documents/compose";
import { createDoc } from "../src/lib/documents/types";
import { ensureExtensions } from "../src/lib/extensions/loader";
import { readFileSync } from "node:fs";
import { buildSearchText } from "../src/lib/search/tokenize";
import {
  inlineImageLines,
  isInlineImageDataUrl,
  stripInlineImages,
} from "../src/lib/documents/images";
import type { MessageImage } from "../src/lib/extensions/types";

import { check } from "./_harness";

ensureExtensions();

const CHART_FENCE = `\`\`\`chart
{"kind":"chart","id":"c1","chartType":"bar","title":"营收","data":[{"季度":"Q1","营收":120}],"xKey":"季度","yKeys":["营收"]}
\`\`\``;

const ANSWER = `## 季度复盘

营收环比增长 12%，主要来自企业客户。

${CHART_FENCE}

结论：Q2 继续投入。`;

/* ------------------------- 1. 标题推断 ------------------------- */

check(
  "标题优先取第一个 markdown 标题（而不是会话标题）",
  titleFromAnswer(ANSWER, "关于营收的问题") === "季度复盘",
  titleFromAnswer(ANSWER, "关于营收的问题"),
);

check(
  "没有标题时取首行，并去掉 markdown 记号",
  titleFromAnswer("**好的**，我帮你整理成三点：\n\n1. A\n2. B", "兜底") === "好的，我帮你整理成三点：",
  titleFromAnswer("**好的**，我帮你整理成三点：\n\n1. A\n2. B", "兜底"),
);

check(
  "正文没有可用文字时用会话标题兜底（而不是空标题）",
  titleFromAnswer("```chart\n{}\n```", "关于营收的问题") === "关于营收的问题",
  titleFromAnswer("```chart\n{}\n```", "关于营收的问题"),
);

const LONG_TITLE = titleFromAnswer(`# ${"很长的标题".repeat(12)}\n\n正文`, "兜底");
check(
  "超长标题截断到 40 字并加省略号",
  LONG_TITLE.length === 41 && LONG_TITLE.endsWith("…"),
  `${LONG_TITLE.length} 字：${LONG_TITLE}`,
);

/* ------------------------- 2. 带不带提问 ------------------------- */

const PROMPT = "帮我把上季度的营收画成图，并给一句结论。";

const withPrompt = composeDraft({ answer: ANSWER, prompt: PROMPT })!;
check(
  "默认把提问放在最前面，渲染成引用块（每行 > 前缀）",
  withPrompt.content.startsWith(`> ${PROMPT}\n\n## 季度复盘`),
  withPrompt.content.slice(0, 60),
);

const withoutPrompt = composeDraft({
  answer: ANSWER,
  prompt: PROMPT,
  includePrompt: false,
})!;
check(
  "显式关掉时只存回答（正文首行就是标题）",
  withoutPrompt.content === ANSWER.trim() && !withoutPrompt.content.includes(">"),
  withoutPrompt.content.slice(0, 40),
);

check(
  "空回答不产出文档（否则会存出一份点开什么都没有的稿子）",
  composeDraft({ answer: "   \n\n " }) === null,
);

/* --------------------- 3. 提问里的围栏必须被转义 --------------------- */

const PROMPT_WITH_FENCE = `照这个数据结构画图：

${CHART_FENCE}`;

const quoted = composeDraft({ answer: "好的。", prompt: PROMPT_WITH_FENCE })!;
const quotedKinds = parseBlocks(quoted.content).map((block) => block.kind);

check(
  "提问里的围栏不会在文档里变成真的块（只留一个 markdown 段）",
  !quotedKinds.includes("chart") && quotedKinds.every((kind) => kind === "markdown"),
  quotedKinds.join(", "),
);

check(
  "转义后原文仍然不含连续三反引号（正则层面就不会误判）",
  !escapeFences(CHART_FENCE).includes("```"),
  escapeFences(CHART_FENCE).split("\n")[0],
);

check(
  "行内 code 不被转义（只处理行首的围栏）",
  escapeFences("`npm run dev` 就够了") === "`npm run dev` 就够了",
  escapeFences("`npm run dev` 就够了"),
);

/* ------------------- 4. 定稿不丢东西 / 坏围栏诚实 ------------------- */

const answerKinds = parseBlocks(ANSWER).map((block) => block.kind);
const docKinds = parseBlocks(withoutPrompt.content).map((block) => block.kind);
check(
  "关掉提问时，文档里的块序列与原消息完全一致",
  JSON.stringify(answerKinds) === JSON.stringify(docKinds),
  `原文 ${answerKinds.join(",")} / 文档 ${docKinds.join(",")}`,
);

check(
  "带提问时不新增块：引用块并进第一段 markdown（块序列与原消息一致）",
  JSON.stringify(parseBlocks(withPrompt.content).map((block) => block.kind)) ===
    JSON.stringify(answerKinds),
  parseBlocks(withPrompt.content).map((block) => block.kind).join(","),
);

const BROKEN = `前面一段说明。

\`\`\`chart
{ 这不是 JSON }
\`\`\`

后面一段说明。`;

const brokenDraft = composeDraft({ answer: BROKEN, includePrompt: false })!;
check(
  "坏围栏原样保留（定稿不做清洗，宁可诚实也不要悄悄吞内容）",
  brokenDraft.content === BROKEN.trim(),
  brokenDraft.content.slice(0, 30),
);

check(
  "坏围栏解析不抛错：降级为 degraded 提示卡 + 前后 markdown",
  (() => {
    const kinds = parseBlocks(brokenDraft.content).map((block) => block.kind);
    return (
      kinds.length === 3 &&
      kinds[0] === "markdown" &&
      kinds[1] === "degraded" &&
      kinds[2] === "markdown"
    );
  })(),
  parseBlocks(brokenDraft.content).map((block) => block.kind).join(","),
);

/* ------------------------- 5. Inbox 追加去重 ------------------------- */

const first = mergeIntoDoc({ content: "", sourceMessageIds: [] }, "msg_1", "第一段");
check(
  "首次追加不带分隔线",
  first.content === "第一段" && first.sourceMessageIds.join(",") === "msg_1" && first.appended,
  first.content,
);

const second = mergeIntoDoc(
  { content: first.content, sourceMessageIds: first.sourceMessageIds },
  "msg_2",
  "第二段",
);
check(
  "再次追加用 --- 分隔（markdown 的分隔线）",
  second.content === "第一段\n\n---\n\n第二段" && second.appended,
  second.content.replace(/\n/g, "\\n"),
);

const duplicate = mergeIntoDoc(
  { content: second.content, sourceMessageIds: second.sourceMessageIds },
  "msg_2",
  "第二段（被编辑过的新版本）",
);
check(
  "同一条消息重复点「存为文档」不会灌两遍，也不改内容",
  duplicate.appended === false && duplicate.content === second.content,
  `appended=${duplicate.appended}`,
);

check(
  "appendSection 对空内容与空追加都保持幂等",
  appendSection("", "x") === "x" && appendSection("x", "") === "x" && appendSection("", "") === "",
);

/* --------------------- 6. 整会话定稿（会话级一键转文档） --------------------- */

const turns = [
  { role: "user" as const, content: PROMPT },
  { role: "assistant" as const, content: ANSWER },
  { role: "user" as const, content: "再补充一句结论。" },
  { role: "assistant" as const, content: "结论：Q4 营收环比 +12%。" },
  { role: "user" as const, content: "   \n\n " }, // 空消息：不占分隔线
];

const whole = composeConversationDraft({ title: "Q3 复盘对话", messages: turns })!;
check(
  "整会话：提问渲染成引用块、回答原样搬、每条消息间 --- 分隔、空消息被跳过",
  whole.content.startsWith(`> ${PROMPT}\n\n---\n\n## 季度复盘`) &&
    whole.content.endsWith("结论：Q4 营收环比 +12%。") &&
    (whole.content.match(/---/g) ?? []).length === 3,
  whole.content.replace(/\n/g, "\\n").slice(0, 80),
);
check(
  "整会话标题用会话标题（它本来就是第一句提问的截断，对全段对话最诚实）",
  whole.title === "Q3 复盘对话",
  whole.title,
);

const fenceTurn = composeConversationDraft({
  title: "t",
  messages: [{ role: "user", content: PROMPT_WITH_FENCE }, { role: "assistant", content: "好的。" }],
})!;
check(
  "整会话里用户提问的围栏同样被转义（与单条定稿同一规矩）",
  parseBlocks(fenceTurn.content).every((block) => block.kind === "markdown"),
  parseBlocks(fenceTurn.content).map((block) => block.kind).join(","),
);

check(
  "全部消息为空的会话不产出文档",
  composeConversationDraft({ title: "t", messages: [{ role: "user", content: "  " }] }) === null,
);

check(
  "conversationSection：用户消息走引用+转义、回答原样、空内容返回 null",
  conversationSection("user", PROMPT) === quoteOf(PROMPT) &&
    conversationSection("assistant", "答案") === "答案" &&
    conversationSection("user", " ") === null,
);
/** 与 compose 内部的 quote 同形态（这里只是断言辅助）。 */
function quoteOf(text: string): string {
  return text.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
}

check(
  "超长会话标题截断到 40 字（与单条定稿同一上限）",
  composeConversationDraft({
    title: "很".repeat(41),
    messages: [{ role: "assistant", content: "正文" }],
  })!.title === `${"很".repeat(40)}…`,
);

/* ------------------------- 6. 映射层 ------------------------- */

function row(partial: Partial<DocumentRow>): DocumentRow {
  return {
    id: "doc_1",
    title: "季度复盘",
    content: ANSWER,
    blocks: "[]",
    inbox: false,
    pinned: false,
    tags: "[]",
    folderId: null,
    sourceConversationId: null,
    sourceMessageIds: "[]",
    shareId: null,
    publishedAt: null,
    summary: "",
    aiTags: "[]",
    docKind: "",
    semanticsHash: "",
    semanticsStatus: "",
    summaryManual: false,
    aiTagsManual: false,
    docKindManual: false,
    createdAt: new Date("2026-11-03T00:00:00Z"),
    updatedAt: new Date("2026-11-03T00:00:00Z"),
    ...partial,
  };
}

const written = docWriteData(
  createDoc({ title: "季度复盘", content: ANSWER, tags: ["营收"], sourceMessageIds: ["msg_1"] }),
);
const indexedBlocks = JSON.parse(written.blocks) as Array<{ kind: string }>;
check(
  "写入时 blocks 由 content 派生（不是另存一份块数组）",
  indexedBlocks.length === parseBlocks(ANSWER).length,
  `${indexedBlocks.length} 块`,
);

const summary = toDocSummary(row({ blocks: written.blocks, tags: '["营收","Q2"]' }));
check(
  "列表摘要不带正文，只给纯文本摘要与块数",
  !("content" in summary) && summary.blockCount === indexedBlocks.length,
  `块 ${summary.blockCount} / 摘要 ${summary.excerpt.slice(0, 20)}`,
);

check(
  "摘要里不出现围栏（否则列表会被 JSON 噪声占满）",
  !summary.excerpt.includes("```") && !summary.excerpt.includes('"chartType"'),
  summary.excerpt,
);

const brokenTags = toDocSummary(row({ tags: "{不是数组}" }));
check("损坏的 tags 退化成空数组而不是抛错", brokenTags.tags.length === 0);

/* ------------- 7. 用户贴图进文档（2026-11-28 用户反馈） -------------
   用户画的图存在 Message.attachments，以前定稿只搬 content，
   整段对话存成文档后就只剩 AI 的回答。以下锁住整条搬运链与派生路径。 */

const IMG_A = {
  mimeType: "image/png",
  dataUrl: "data:image/png;base64,QUJD",
} satisfies MessageImage;
const IMG_B = {
  mimeType: "image/jpeg",
  dataUrl: "data:image/jpeg;base64,RAJTQ===",
} satisfies MessageImage;
const BAD_IMG = {
  mimeType: "image/svg+xml",
  dataUrl: "data:image/svg+xml,<svg/onload=alert(1)>",
} satisfies MessageImage;

check(
  "内联图片白名单：只放行站内会产生的位图 data URL",
  isInlineImageDataUrl(IMG_A.dataUrl) &&
    isInlineImageDataUrl(IMG_B.dataUrl) &&
    !isInlineImageDataUrl(BAD_IMG.dataUrl) &&
    !isInlineImageDataUrl("https://x.example/a.png"),
);

const imageLines = inlineImageLines([BAD_IMG, IMG_A, IMG_B]);
check(
  "图片行跳过坏数据，编号仍然连续",
  imageLines.length === 2 &&
    imageLines[0] === `![用户附图 1](${IMG_A.dataUrl})` &&
    imageLines[1] === `![用户附图 2](${IMG_B.dataUrl})`,
  imageLines.join(" | "),
);

const sectionWithImage = conversationSection("user", "帮我看这张图", [IMG_A, IMG_B])!;
check(
  "conversationSection：文字与图片一起进引用块，文字在前",
  sectionWithImage.startsWith("> 帮我看这张图") &&
    sectionWithImage.includes(`> ![用户附图 1](${IMG_A.dataUrl})`) &&
    sectionWithImage.includes(`> ![用户附图 2](${IMG_B.dataUrl})`),
  sectionWithImage.replace(/\n/g, "\\n"),
);

check(
  "纯图消息不再被丢（本次 bug 的根因）",
  conversationSection("user", "  ", [IMG_A]) === `> ![用户附图 1](${IMG_A.dataUrl})` &&
    conversationSection("user", "  ") === null,
);

const wholeWithImages = composeConversationDraft({
  title: "用例图讨论",
  messages: [
    { role: "user", content: "帮我看看我画的这个：", images: [IMG_A] },
    { role: "assistant", content: "这是一张用例图。" },
    { role: "user", content: "", images: [IMG_B] },
    { role: "assistant", content: "补充：还缺系统边界。" },
  ],
 })!;
check(
  "整会话定稿：开头的图与中间的纯图消息都在文档里",
  wholeWithImages.content.includes(IMG_A.dataUrl) &&
    wholeWithImages.content.includes(IMG_B.dataUrl) &&
    (wholeWithImages.content.match(/---/g) ?? []).length === 3,
  wholeWithImages.content.replace(/\n/g, "\\n").slice(0, 120),
);

check(
  "单条定稿：只贴图没写字的提问也进引用块",
  composeDraft({ answer: "这是用例图。", prompt: "", promptImages: [IMG_A] })!.content ===
    `> ![用户附图 1](${IMG_A.dataUrl})\n\n这是用例图。`,
);
check(
  "includePrompt=false 时连图一起不带（决策 #2 不变）",
  !composeDraft({
    answer: "答案",
    prompt: "提问",
    promptImages: [IMG_A],
    includePrompt: false,
  })!.content.includes(IMG_A.dataUrl),
);

const stripped = stripInlineImages(`> 看图\n> ![用户附图 1](${IMG_A.dataUrl})\n\n结论：OK`);
check(
  "派生路径剥离 base64，留下图片占位与正文",
  !stripped.includes("QUJD") &&
    stripped.includes("（附图：用户附图 1）") &&
    stripped.includes("结论：OK"),
  stripped,
);

const searchText = buildSearchText({
  title: "用例图",
  content: `正文\n\n![用户附图 1](${IMG_A.dataUrl})`,
});
check(
  "检索列不吞 base64（否则一张图就是几十万个无意义词）",
  !searchText.includes("QUJD") && searchText.includes("正文"),
  searchText.slice(0, 80),
);

const imageContent = `> 看图\n> ![用户附图 1](${IMG_A.dataUrl})\n\n答案。`;
const imageBlocks = docWriteData(createDoc({ title: "t", content: imageContent })).blocks;
check(
  "blocks 缓存不复制 base64，块数与 content 解析一致",
  !imageBlocks.includes("QUJD") &&
    JSON.parse(imageBlocks).length === parseBlocks(imageContent).length,
  imageBlocks.slice(0, 80),
);

const docsRouteSrc = readFileSync("src/app/api/documents/route.ts", "utf8");
check(
  "整会话与单条定稿都查了 attachments（纯函数测不到路由接线）",
  (docsRouteSrc.match(/attachments: true/g) ?? []).length >= 2 &&
    docsRouteSrc.includes("parseAttachments"),
);
