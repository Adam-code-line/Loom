/**
 * 分区导语的自动生成（docs/04-知识区与Wiki/索引导语自动生成.md）。
 *
 * 分区门户的简介卡读索引页正文导语（`indexPages[].lead`）。本模块让 AI 在
 * 索引创建后自动写这段导语，卡片上的「生成简介」按钮也走同一入口。
 *
 * 落库口径（用户拍板）：
 *   - 直接写入索引页正文，并记 `derivedHash`——AI 写的导语仍可被下次生成覆盖；
 *   - 人改过索引页（冻结判据与 `ensure-index.ts` 同一口径 `indexPageFreezeState`）
 *     → 不再生成，返回 frozen；
 *   - 只写导语相关的派生列（content / blocks / searchText / derivedHash），
 *     不碰 tags / folder / pinned——`docWriteData` 是全字段写，这里不能用。
 *
 * 模型选择与补全复用 `@/lib/llm/oneshot`（与语义摘要同一口径）。
 */
import { prisma } from "@/lib/db";
import { deriveDocumentBlocks } from "@/lib/db-mappers";
import { parseTags } from "@/lib/documents/tags";
import { INDEX_DOC_KIND } from "@/lib/documents/taxonomy";
import { completeText, resolveDefaultModel } from "@/lib/llm/oneshot";
import type { ResolvedTextModel } from "@/lib/llm/oneshot";
import { logEvent } from "@/lib/observability";
import { buildSearchText } from "@/lib/search/tokenize";
import type { ChatMessage } from "@/lib/extensions/types";

import { contentHash } from "./content-hash";
import { indexPageFreezeState } from "./index-status";
import { INDEX_PAGE_TITLE } from "./index-tree";
import { loadWikiIndexTree } from "./load-index-tree";
import { syncDocumentLinks } from "./links-sync";
import { recordContentUpdate } from "./updates-record";

/* --------------------------- 上下文投影 --------------------------- */

/**
 * 建树后节点的最小结构（WikiIndexTreeNode 结构上可直接传入，verify 用轻量 fixture）。
 * 主题分支故意不声明 `children`：树里的主题节点还带来源叶子，
 * 多余的属性不影响结构兼容，声明了反而会要求叶子也满足本类型。
 */
export type IndexIntroTreeNode =
  | {
      kind: "index";
      title: string;
      recursiveTopicCount: number;
      children: readonly IndexIntroTreeNode[];
    }
  | {
      kind: "topic";
      title: string;
      sourceCount: number;
      summary: string;
    };

type IndexIntroRoot = Extract<IndexIntroTreeNode, { kind: "index" }>;

export interface IndexIntroContext {
  title: string;
  topicCount: number;
  /** 直接子索引标题（用于概括分区结构）。 */
  childIndexes: string[];
  topics: Array<{ title: string; sourceCount: number; summary: string }>;
}

export const INDEX_INTRO_TOPIC_LIMIT = 40;
const SUMMARY_IN_PROMPT_CHARS = 80;

/**
 * 从分区根节点收集导语素材：直接子索引名 + 子树主题（标题 / 来源数 / 摘要）。
 * 主题按树序取前 N 个，N 之后不再采——导语只概括门面，不需要全量清单。
 */
export function collectIndexIntroContext(
  root: IndexIntroRoot,
  limit = INDEX_INTRO_TOPIC_LIMIT,
): IndexIntroContext {
  const childIndexes: string[] = [];
  const topics: IndexIntroContext["topics"] = [];

  const walk = (node: IndexIntroTreeNode, depth: number) => {
    if (node.kind === "index") {
      if (depth === 1) childIndexes.push(node.title);
      for (const child of node.children) walk(child, depth + 1);
      return;
    }
    if (topics.length < limit) {
      topics.push({
        title: node.title,
        sourceCount: node.sourceCount,
        summary: node.summary.trim(),
      });
    }
  };
  for (const child of root.children) walk(child, 1);

  return {
    title: root.title,
    topicCount: root.recursiveTopicCount,
    childIndexes,
    topics,
  };
}

export function buildIndexIntroMessages(context: IndexIntroContext): ChatMessage[] {
  const lines = [`分区：${context.title}`, `主题数：${context.topicCount}`];
  if (context.childIndexes.length > 0) {
    lines.push(`子索引：${context.childIndexes.join("、")}`);
  }
  lines.push("主题清单（标题 / 来源数 / 摘要）：");
  for (const topic of context.topics) {
    const summary =
      topic.summary.length > SUMMARY_IN_PROMPT_CHARS
        ? `${topic.summary.slice(0, SUMMARY_IN_PROMPT_CHARS)}…`
        : topic.summary;
    lines.push(`- ${topic.title}（${topic.sourceCount} 篇）${summary ? `：${summary}` : ""}`);
  }

  return [
    {
      role: "system",
      content:
        "你是知识库分区编辑。为给定分区写一段中文导语，让读者一眼知道这个分区收什么、主题之间有什么共同脉络。\n" +
        "要求：1~3 句、不超过 120 字；只依据给出的主题清单，不编造不存在的主题、数字或结论；\n" +
        "平实陈述，不写标题、列表、Markdown、引号，直接输出导语正文。",
    },
    { role: "user", content: lines.join("\n") },
  ];
}

/**
 * 解析模型输出：剥围栏 / 常见前缀 / 包裹引号 → 压成单行。
 * 太短（<6 字）视为没生成；过长截断到 160 字。解析失败返回 null（调用方静默）。
 */
export function parseIndexIntroResponse(text: string): string | null {
  let s = text
    .trim()
    .replace(/^```(?:markdown|md|text)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  s = s.replace(/^(?:导语|简介|分区导语)[：:]\s*/, "");
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(/^["'“”「『]+/, "").replace(/["'“”」』]+$/, "").trim();
  if (s.length < 6) return null;
  return s.length > 160 ? `${s.slice(0, 160)}…` : s;
}

/* --------------------------- 主流程 --------------------------- */

export type IndexIntroOutcome =
  | "generated"
  | "frozen"
  | "empty"
  | "not_index"
  | "no_model"
  | "invalid_output"
  | "error";

export interface IndexIntroResult {
  outcome: IndexIntroOutcome;
  intro?: string;
}

function fail(outcome: IndexIntroOutcome, docId: string): IndexIntroResult {
  logEvent("wiki.intro", { outcome, docId: docId.slice(0, 8) });
  return { outcome };
}

/**
 * 为一个分区根索引生成导语并写回索引页正文。
 *
 * 前置闸门（任一不满足即原样返回结局，不产生写入）：
 * 文档存在且属于 owner、是索引页（排除全局《知识库索引》快照）、未冻结、
 * 在统一索引树里是索引节点、子树至少有一个主题。
 */
export async function generateIndexIntro(
  ownerId: string,
  docId: string,
): Promise<IndexIntroResult> {
  let model: ResolvedTextModel | null = null;
  try {
    const row = await prisma.document.findUnique({
      where: { id: docId },
      select: {
        id: true,
        ownerId: true,
        title: true,
        content: true,
        derivedHash: true,
        docKind: true,
        inbox: true,
        tags: true,
        summary: true,
      },
    });
    if (
      !row ||
      row.ownerId !== ownerId ||
      row.docKind !== INDEX_DOC_KIND ||
      row.inbox ||
      row.title === INDEX_PAGE_TITLE
    ) {
      return fail("not_index", docId);
    }
    if (indexPageFreezeState(row) !== "ok") return fail("frozen", docId);

    const tree = await loadWikiIndexTree(ownerId);
    const node = tree.nodeById.get(docId);
    if (!node || node.kind !== "index") return fail("not_index", docId);

    const context = collectIndexIntroContext(node);
    if (context.topics.length === 0) return fail("empty", docId);

    model = await resolveDefaultModel("CONTEXT_SEMANTICS_MODEL");
    if (!model) {
      logEvent("wiki.intro", { outcome: "no_model", docId: docId.slice(0, 8) });
      return { outcome: "no_model" };
    }

    const text = await completeText(model, buildIndexIntroMessages(context), {
      temperature: 0.4,
      // 思考型模型的思考 token 计入输出预算（详见 oneshot.ts），导语本身很短，
      // 这里主要是给思考留余量。
      maxTokens: 2048,
      timeoutMs: 45_000,
    });
    const intro = parseIndexIntroResponse(text);
    if (!intro) {
      logEvent("wiki.intro", {
        outcome: "invalid_output",
        docId: docId.slice(0, 8),
        provider: model.providerId,
        model: model.model,
      });
      return { outcome: "invalid_output" };
    }

    // 生成期间用户打开索引页改了正文 → 冻结生效，丢弃这次结果。
    const fresh = await prisma.document.findUnique({
      where: { id: docId },
      select: { content: true, derivedHash: true },
    });
    if (!fresh || indexPageFreezeState(fresh) !== "ok") return fail("frozen", docId);
    const beforeContent = fresh.content;

    await prisma.document.update({
      where: { id: docId },
      data: {
        content: intro,
        blocks: deriveDocumentBlocks(intro),
        searchText: buildSearchText({
          title: row.title,
          content: intro,
          tags: parseTags(row.tags),
          summary: row.summary || undefined,
        }),
        derivedHash: contentHash(intro),
      },
    });
    await syncDocumentLinks(docId, ownerId, intro);
    await recordContentUpdate({
      ownerId,
      documentId: docId,
      docKind: row.docKind,
      inbox: row.inbox,
      before: { title: row.title, content: beforeContent, sourceDocIds: [] },
      after: { title: row.title, content: intro, sourceDocIds: [] },
      via: "intro",
      actorId: null,
    });

    logEvent("wiki.intro", {
      outcome: "generated",
      docId: docId.slice(0, 8),
      provider: model.providerId,
      model: model.model,
    });
    return { outcome: "generated", intro };
  } catch (error) {
    logEvent(
      "wiki.intro",
      {
        outcome: "error",
        reason: error instanceof Error ? error.message.slice(0, 120) : "unknown",
        docId: docId.slice(0, 8),
        provider: model?.providerId,
        model: model?.model,
      },
      "warn",
    );
    return { outcome: "error" };
  }
}
