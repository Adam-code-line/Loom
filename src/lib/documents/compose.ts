/**
 * 「消息 → 文档」的拼装：纯函数，不碰数据库。
 *
 * 为什么单独抽出来：
 *   1. 它是 P0 唯一有"内容判断"的地方（标题怎么取、提问要不要带、重复存怎么去重），
 *      抽成纯函数就能直接断言，不用起库；
 *   2. 服务端路由只负责"查消息 → 调这里 → 落库"，没有第二份规则。
 *
 * 一条刻意的选择：**原文原样搬，不做清洗**。
 * 围栏写坏了的消息存成文档后，阅读时仍会退化成源码文本——那正是我们想要的诚实行为
 * （和 blocks-parser 的降级策略一致），而不是在定稿时悄悄吞掉一段内容。
 *
 * 用户消息的图片不在 content 里（在 `Message.attachments`），所以由调用方解析后
 * 传进来，写成 `![用户附图 N](data:…)` 一并进引用块——规则见 `images.ts`。
 * 没有这一步，定稿会静默丢掉用户画给 AI 的图（2026-11-28 用户反馈）。
 */

import type { MessageImage } from "@/lib/extensions/types";
import { inlineImageLines } from "./images";

/** 追加多段内容时的分隔：单独一行 `---` 在 markdown 里就是一条分隔线。 */
const SEPARATOR = "\n\n---\n\n";

const MAX_TITLE = 40;

/**
 * 把行首的围栏转义掉。
 *
 * 只在「带提问」时需要：用户提问里可能贴了一段 ```chart，而 blocks-parser 的
 * FENCE_RE 不锚定行首——引用了它的文档会把**别人的提问里的代码**渲染成真的块。
 * 转义后（`\`\`\`` 而非 ```）正则匹配不到、markdown 仍显示成三个反引号，
 * 内容不丢、语义正确。
 *
 * 只处理**行首**的连续反引号：行内的 `` `code` `` 是正常 markdown，不该被动。
 */
export function escapeFences(text: string): string {
  return text.replace(/^([ \t>]*)(`{3,})/gm, (_m, lead: string, ticks: string) => {
    // 逐个加反斜杠：既避开 FENCE_RE 的连续三反引号，也避开"未闭合围栏"的探测。
    return lead + ticks.split("").map((ch) => `\\${ch}`).join("");
  });
}

/** 把一段文字变成 blockquote（引用块）：每行前面加 `> `。 */
function quote(text: string): string {
  return text
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

/** 去掉 markdown 记号，只留下能当标题的纯文本。 */
function stripMarks(text: string): string {
  return text
    .replace(/^[>#\s]+/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/^\[[ xX]\]\s+/, "")
    .replace(/[*_`~]/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .trim();
}

/**
 * 从回答里取标题：优先第一个 markdown 标题，其次第一行非空文字，最后用会话标题兜底。
 *
 * 为什么不用会话标题做主标题：会话标题是**第一句用户提问**的截断，
 * 和"这份文档讲什么"常常不是一回事（用户先问了个开场问题，答案才是正文）。
 */
export function titleFromAnswer(answer: string, fallback = "未命名文档"): string {
  // 围栏行与 JSON 行不参与取标题：回答以 ```chart 开头时，取到的会是 "chart"，
  // 再下一行是 "{"kind":…}" —— 两个都比用会话标题兜底还糟。
  const lines = answer
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith("```") &&
        !/^[[{]/.test(line) &&
        !/^[\]}]/.test(line),
    );

  const heading = lines
    .map((line) => line.match(/^#{1,6}\s+(.+)$/))
    .find((match): match is RegExpMatchArray => Boolean(match));

  const raw = heading?.[1] ?? lines[0] ?? "";
  const title = stripMarks(raw) || fallback.trim() || "未命名文档";
  return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE)}…` : title;
}

export interface ComposeInput {
  /** 这条回答的原文（message.content）。 */
  answer: string;
  /** 同一轮里上一条用户消息；没有就只存回答。 */
  prompt?: string | null;
  /** 上一条用户消息附的图片（message.attachments 解析结果）。 */
  promptImages?: readonly MessageImage[];
  /** 会话标题，作为标题兜底。 */
  conversationTitle?: string;
  /** 默认 true（决策 #2：默认带提问，可关）。 */
  includePrompt?: boolean;
}

export interface ComposedDraft {
  title: string;
  content: string;
}

/**
 * 一条回答 → 一份文档草稿。
 *
 * 空回答返回 null（由调用方决定报错还是跳过）：存一份空文档没有意义，
 * 而且会让"存为文档"看起来成功、点开却什么都没有。
 */
export function composeDraft(input: ComposeInput): ComposedDraft | null {
  const answer = input.answer.trim();
  if (!answer) return null;

  const prompt = input.prompt?.trim();
  // 提问与它的图同属一条消息：文字在前、图片行在后，一起包进引用块。
  // 只有图没有文字的提问（画板「发给 AI」常常是这样）也照样带进文档。
  const promptLines = [
    ...(prompt ? [escapeFences(prompt)] : []),
    ...inlineImageLines(input.promptImages),
  ];
  const withPrompt = input.includePrompt !== false && promptLines.length > 0;

  const content = withPrompt
    ? `${quote(promptLines.join("\n"))}\n\n${answer}`
    : answer;

  return {
    title: titleFromAnswer(answer, input.conversationTitle ?? "未命名文档"),
    content,
  };
}

/**
 * 会话定稿里一条消息的形态（会话级与单条级共用）：
 * 用户消息渲染成引用块（提问里的围栏照常转义，附图一并进引用块），
 * AI 回答原样搬。**文字和图都没有**的消息才返回 null——纯图消息
 * （画板草图、只贴了图没写字）也必须留下，这是本次修复的要点。
 */
export function conversationSection(
  role: "user" | "assistant",
  content: string,
  images?: readonly MessageImage[],
): string | null {
  const text = content.trim();
  if (role === "assistant") return text || null;
  const lines = [
    ...(text ? [escapeFences(text)] : []),
    ...inlineImageLines(images),
  ];
  if (lines.length === 0) return null;
  return quote(lines.join("\n"));
}

/**
 * 整个会话 → 一份文档草稿（会话级一键定稿）。
 *
 * 与 composeDraft 的分工：单条定稿是"一条回答 + 它的提问"，
 * 这里的输入是**全部消息按时间序**——用户提问一律引用块（能分清"谁说的"），
 * 回答原样搬，问答之间用 --- 分隔。标题直接用会话标题：
 * 会话标题本来就是第一句提问的截断，对"整段对话讲了什么"是最诚实的概括。
 * 全部消息都为空（无文字也无图）时返回 null（存一份空文档没有意义）。
 */
export function composeConversationDraft(input: {
  title: string;
  messages: ReadonlyArray<{
    role: "user" | "assistant";
    content: string;
    images?: readonly MessageImage[];
  }>;
}): ComposedDraft | null {
  let content = "";
  for (const message of input.messages) {
    const section = conversationSection(message.role, message.content, message.images);
    if (!section) continue;
    content = appendSection(content, section);
  }
  if (!content) return null;

  const base = input.title.trim() || "未命名文档";
  const title = base.length > MAX_TITLE ? `${base.slice(0, MAX_TITLE)}…` : base;
  return { title, content };
}

/** 追加一段内容；已有内容为空时不带分隔线。 */
export function appendSection(content: string, section: string): string {
  const base = content.trim();
  const next = section.trim();
  if (!base) return next;
  if (!next) return base;
  return `${base}${SEPARATOR}${next}`;
}

export interface MergeResult {
  content: string;
  sourceMessageIds: string[];
  /** false = 这条消息已经在里面了（重复点「存为文档」不会灌两遍）。 */
  appended: boolean;
}

/**
 * 把一次定稿合并进已有文档（Inbox 草稿就是这么长的）。
 *
 * 去重键是 **messageId** 而不是内容哈希：同一条消息被编辑过、重新定稿时，
 * 用户期待的是"更新那一段"而不是"多出一份副本"。P0 先做到"不重复追加"，
 * 真正的"替换那一段"等 P1 有了块级编辑再说。
 */
export function mergeIntoDoc(
  existing: { content: string; sourceMessageIds: string[] },
  messageId: string,
  section: string,
): MergeResult {
  if (existing.sourceMessageIds.includes(messageId)) {
    return {
      content: existing.content,
      sourceMessageIds: existing.sourceMessageIds,
      appended: false,
    };
  }
  return {
    content: appendSection(existing.content, section),
    sourceMessageIds: [...existing.sourceMessageIds, messageId],
    appended: true,
  };
}
