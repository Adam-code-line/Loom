import { prisma } from "@/lib/db";
import { deriveDocumentBlocks, parseStringArray } from "@/lib/db-mappers";
import { syncDocumentSources } from "@/lib/documents/sources";
import { DOC_TAGS_MAX, normalizeTags, parseTags } from "@/lib/documents/tags";
import { TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { scheduleSemantics } from "@/lib/context/semantics";
import { logEvent } from "@/lib/observability";
import { buildSearchText } from "@/lib/search/tokenize";

import { ensureIndexPage } from "./ensure-index";
import { autoPlaceUnplacedTopics, isWikiNodeLocked, removeTopicNodeInTx } from "./index-navigation";
import { syncDocumentLinks } from "./links-sync";
import { documentTopicTags } from "./topics";
import { effectiveSources } from "./topic-duplication";
import { filterDuplicateParagraphs, WIKI_DUP_THRESHOLD } from "./upsert";
import { recordContentUpdate, recordWikiUpdate } from "./updates-record";

/**
 * 主题页合并器（docs/04-知识区与Wiki/主题页重复编译防护与合并方案.md §4.5，P1）。
 *
 * 一次合并把两篇同源主题页变一篇：
 *   1. 选 canonical（人工指定 > 来源更多 > 创建更早）；
 *   2. 来源 / auto 名册 / 标签 / 置顶取并集，关系表同事务双写；
 *   3. 正文按固定四节（结论 / 依据 / 待确认 / 相关主题）逐节合并，
 *      段落去重与矛盾标记复用 `upsert.ts` / `conflict.ts` 的既有实现（B2/B5）；
 *   4. 被并页只置 `mergedIntoDocId`（重定向页，不删、不改正文、不改写双链），
 *      索引节点删除并记 `WikiIndexChange`；`unmerge` 用版本快照还原。
 *
 * 红线：合并是正文变更，只允许人工触发（§七-5），Agent 只产体检问题与提示。
 * 纯函数（选 canonical / 四节合并）导出给 verify 直测，IO 只负责取数与落库。
 */

/* ------------------------------ 纯函数：四节合并 ------------------------------ */

/** 主题页固定四节（与 `lint.ts` 的 `TOPIC_PAGE_SECTIONS` 同一份约定）。 */
export const TOPIC_SECTION_ORDER = ["结论", "依据", "待确认", "相关主题"] as const;
export type TopicSectionName = (typeof TOPIC_SECTION_ORDER)[number];

export interface TopicPageSections {
  /** 第一个二级标题之前的内容（导语 / H1）。 */
  lead: string;
  /** 四节正文；缺省为空串。 */
  sections: Record<TopicSectionName, string>;
  /** 四节之外的小节（保序）：合并时折进「依据」，不新增二级标题。 */
  extra: Array<{ heading: string; body: string }>;
}

const H2_RE = /^##\s+(.+?)\s*$/;

function emptySections(): Record<TopicSectionName, string> {
  return { 结论: "", 依据: "", 待确认: "", 相关主题: "" };
}

function isTopicSectionName(value: string): value is TopicSectionName {
  return (TOPIC_SECTION_ORDER as readonly string[]).includes(value);
}

/**
 * 把主题页正文拆成「导语 + 四节 + 其它小节」。
 *
 * 只认二级标题：一级标题属于导语（保留原文），三级及以下属于所在小节正文。
 */
export function parseTopicSections(content: string): TopicPageSections {
  const lead: string[] = [];
  const sections = emptySections();
  const extra: Array<{ heading: string; body: string }> = [];
  let current: { kind: "lead" } | { kind: "section"; name: TopicSectionName } | {
    kind: "extra";
    index: number;
  } = { kind: "lead" };

  const append = (line: string): void => {
    if (current.kind === "lead") {
      lead.push(line);
    } else if (current.kind === "section") {
      sections[current.name] = sections[current.name]
        ? `${sections[current.name]}\n${line}`
        : line;
    } else {
      const item = extra[current.index];
      item.body = item.body ? `${item.body}\n${line}` : line;
    }
  };

  for (const line of content.split(/\r?\n/)) {
    const match = H2_RE.exec(line);
    if (match) {
      const heading = match[1].trim();
      if (isTopicSectionName(heading)) {
        current = { kind: "section", name: heading };
      } else {
        extra.push({ heading, body: "" });
        current = { kind: "extra", index: extra.length - 1 };
      }
      continue;
    }
    append(line);
  }

  return { lead: lead.join("\n").trim(), sections, extra };
}

export interface MergeTopicContentInput {
  canonicalContent: string;
  mergedContent: string;
  mergedTitle: string;
  /** 合并日期（YYYY-MM-DD），写进「并入自」锚点。 */
  mergedAt: string;
  /** 段落去重阈值（默认与 `wiki_upsert` 同一份）。 */
  threshold?: number;
}

export interface MergeTopicContentResult {
  content: string;
  /** 实际追加的段落数（去重后）。 */
  appended: number;
  /** 被判为重复而丢弃的段落数。 */
  dropped: number;
  /** 疑似矛盾、已保留并加「待确认」标记的段落数。 */
  conflicts: number;
  /** 有内容写入的小节名（四节 + `其它`）。 */
  sectionsTouched: string[];
}

/**
 * 两篇主题页正文按固定四节合并（纯函数）。
 *
 * 规则：
 *   - 导语：canonical 优先，空则用被并页；
 *   - 四节：canonical 原有内容在前，被并页段落经段落级去重后追加；
 *     矛盾段落保留并加 `conflictMarker`（不覆盖旧结论）；
 *   - 「并入自《X》（日期）」锚点只在**第一次真正追加**时写一行，避免每段一条噪声；
 *   - 被并页的四节之外小节折进「依据」（带加粗小节名），不新增二级标题——
 *     新增标题会让 `page_schema` 体检把它当成未知结构。
 */
export function mergeTopicContent(input: MergeTopicContentInput): MergeTopicContentResult {
  const threshold = input.threshold ?? WIKI_DUP_THRESHOLD;
  const canonical = parseTopicSections(input.canonicalContent);
  const incoming = parseTopicSections(input.mergedContent);
  const anchor = `> 并入自《${input.mergedTitle}》（${input.mergedAt}）`;

  const sections = { ...canonical.sections };
  const touched: string[] = [];
  let anchorWritten = false;
  let appended = 0;
  let dropped = 0;
  let conflicts = 0;

  const appendTo = (name: TopicSectionName, body: string, prefix?: string): void => {
    if (!body.trim()) return;
    const result = filterDuplicateParagraphs(sections[name], body, threshold);
    dropped += result.dropped;
    conflicts += result.conflicts.length;
    if (!result.content.trim()) return;
    const block = [prefix, result.content].filter(Boolean).join("\n\n");
    const head = anchorWritten ? "" : `${anchor}\n\n`;
    anchorWritten = true;
    sections[name] = sections[name].trim()
      ? `${sections[name].trim()}\n\n${head}${block}`
      : `${head}${block}`;
    appended += result.kept;
    touched.push(name);
  };

  for (const name of TOPIC_SECTION_ORDER) {
    appendTo(name, incoming.sections[name]);
  }
  // 四节之外的来源页小节：折进「依据」，不新增二级标题。
  for (const item of incoming.extra) {
    appendTo("依据", item.body, `**${item.heading}**`);
  }

  const parts: string[] = [];
  const lead = canonical.lead || incoming.lead;
  if (lead) parts.push(lead);
  for (const name of TOPIC_SECTION_ORDER) {
    const body = sections[name].trim();
    if (body) parts.push(`## ${name}\n\n${body}`);
  }
  // canonical 自己的其它小节原样保留（不丢人工结构）。
  for (const item of canonical.extra) {
    const body = item.body.trim();
    if (body) parts.push(`## ${item.heading}\n\n${body}`);
  }

  return {
    content: parts.length > 0 ? `${parts.join("\n\n")}\n` : "",
    appended,
    dropped,
    conflicts,
    sectionsTouched: [...new Set(touched)],
  };
}

/* ------------------------------ 纯函数：选 canonical ------------------------------ */

export interface MergeTopicCandidateRef {
  id: string;
  title: string;
  /** 有效来源（`effectiveSources` 算好后传入）。 */
  sources: readonly string[];
  createdAt: number;
}

export type CanonicalReason = "preferred" | "more_sources" | "earlier" | "id";

export interface CanonicalChoice {
  canonical: MergeTopicCandidateRef;
  /** 将被置为重定向页的一侧。 */
  redirect: MergeTopicCandidateRef;
  reason: CanonicalReason;
}

/**
 * 选主页面：人工指定 > 来源更多 > 创建更早 > id 字典序（保证同输入同输出）。
 * 规则写死并展示在确认弹窗（方案 §4.5-1）。
 */
export function pickCanonicalTopic(
  a: MergeTopicCandidateRef,
  b: MergeTopicCandidateRef,
  preferredId?: string,
): CanonicalChoice {
  const choose = (canonical: MergeTopicCandidateRef, reason: CanonicalReason): CanonicalChoice => ({
    canonical,
    redirect: canonical.id === a.id ? b : a,
    reason,
  });
  if (preferredId === a.id) return choose(a, "preferred");
  if (preferredId === b.id) return choose(b, "preferred");
  if (a.sources.length !== b.sources.length) {
    return a.sources.length > b.sources.length ? choose(a, "more_sources") : choose(b, "more_sources");
  }
  if (a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? choose(a, "earlier") : choose(b, "earlier");
  }
  return a.id.localeCompare(b.id) <= 0 ? choose(a, "id") : choose(b, "id");
}

/** 合并预览：来源 / 小节差异（UI 确认弹窗与 API 预检共用）。 */
export interface MergePreview {
  canonical: { id: string; title: string; sources: number; reason: CanonicalReason };
  redirect: { id: string; title: string; sources: number };
  /** 合并后的来源总数（并集）。 */
  sourceUnion: number;
  /** 只有被并页声明、canonical 没有的来源数。 */
  newSources: number;
  /** 两边都有的来源数。 */
  sharedSources: number;
  /** 被并页有内容、canonical 缺省的小节。 */
  newSections: string[];
  /** 被并页正文中未在 canonical 出现的小节（含其它小节名）。 */
  mergedTitle: string;
}

export function buildMergePreview(input: {
  a: MergeTopicCandidateRef & { content: string };
  b: MergeTopicCandidateRef & { content: string };
  preferredId?: string;
}): MergePreview {
  const choice = pickCanonicalTopic(input.a, input.b, input.preferredId);
  const canonicalRef =
    choice.canonical.id === input.a.id
      ? { ref: input.a, content: input.a.content }
      : { ref: input.b, content: input.b.content };
  const redirectRef =
    choice.redirect.id === input.a.id
      ? { ref: input.a, content: input.a.content }
      : { ref: input.b, content: input.b.content };
  const canonicalSources = new Set(canonicalRef.ref.sources);
  const redirectSources = new Set(redirectRef.ref.sources);
  let shared = 0;
  let added = 0;
  for (const id of redirectSources) {
    if (canonicalSources.has(id)) shared += 1;
    else added += 1;
  }
  const canonicalSections = parseTopicSections(canonicalRef.content);
  const redirectSections = parseTopicSections(redirectRef.content);
  const newSections = TOPIC_SECTION_ORDER.filter(
    (name) => redirectSections.sections[name].trim() && !canonicalSections.sections[name].trim(),
  );
  return {
    canonical: {
      id: choice.canonical.id,
      title: choice.canonical.title,
      sources: choice.canonical.sources.length,
      reason: choice.reason,
    },
    redirect: {
      id: choice.redirect.id,
      title: choice.redirect.title,
      sources: choice.redirect.sources.length,
    },
    sourceUnion: new Set([...canonicalSources, ...redirectSources]).size,
    newSources: added,
    sharedSources: shared,
    newSections,
    mergedTitle: choice.redirect.title,
  };
}

/* ------------------------------ IO：合并 / 撤销 ------------------------------ */

/** 合并前快照的版本备注前缀（`unmerge` 靠它定位要恢复的那一版）。 */
export const MERGE_SNAPSHOT_NOTE = "合并前快照";
/** 合并结果版本的备注前缀。 */
export const MERGE_RESULT_NOTE = "合并主题页";
/** 撤销合并版本的备注前缀。 */
export const MERGE_UNDO_NOTE = "撤销合并";

export type MergeTopicsFailure =
  | "not_found"
  | "not_topic"
  | "draft"
  | "already_merged"
  | "same_doc"
  | "index_node_locked";

export interface MergeTopicsResult {
  ok: boolean;
  reason?: MergeTopicsFailure;
  message?: string;
  canonicalId?: string;
  mergedDocId?: string;
  sources?: number;
  appended?: number;
  conflicts?: number;
}

interface MergeDocRow {
  id: string;
  title: string;
  content: string;
  tags: string;
  pinned: boolean;
  inbox: boolean;
  docKind: string;
  sourceDocIds: string;
  autoSourceDocIds: string;
  mergedIntoDocId: string | null;
  createdAt: Date;
}

const MERGE_DOC_SELECT = {
  id: true,
  title: true,
  content: true,
  tags: true,
  pinned: true,
  inbox: true,
  docKind: true,
  sourceDocIds: true,
  autoSourceDocIds: true,
  mergedIntoDocId: true,
  createdAt: true,
} as const;

function toCandidateRef(row: MergeDocRow): MergeTopicCandidateRef {
  return {
    id: row.id,
    title: row.title,
    sources: effectiveSources({
      sourceDocIds: parseStringArray(row.sourceDocIds),
      content: row.content,
    }),
    createdAt: row.createdAt.getTime(),
  };
}

function unionIds(...lists: ReadonlyArray<readonly string[]>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const raw of list) {
      const id = raw.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * 合并两篇主题页（人工直接执行 + 审计）。
 *
 * `intoDocId` 是人工选定的主页面（canonical）；`fromDocId` 变成重定向页。
 * 只接受**同一 owner 的正式主题页**：草稿（inbox）与已合并页都不能当任意一侧。
 */
export async function mergeTopics(input: {
  ownerId: string;
  fromDocId: string;
  intoDocId: string;
  actorId: string;
  /** 索引节点被锁定时是否强制（默认 false：先要求人工解锁确认）。 */
  force?: boolean;
}): Promise<MergeTopicsResult> {
  const { ownerId, fromDocId, intoDocId, actorId } = input;
  if (fromDocId === intoDocId) {
    return { ok: false, reason: "same_doc", message: "不能把主题页并入自己" };
  }

  const loaded = await loadMergePair(prisma, ownerId, fromDocId, intoDocId);
  if ("reason" in loaded) return { ok: false, reason: loaded.reason, message: loaded.message };

  const { from, into } = loaded;
  if ((await isWikiNodeLocked(fromDocId)) && input.force !== true) {
    return {
      ok: false,
      reason: "index_node_locked",
      message: "《" + from.title + "》的索引节点已锁定：请在结构工作台解锁后再合并",
    };
  }

  const merged = mergeTopicContent({
    canonicalContent: into.content,
    mergedContent: from.content,
    mergedTitle: from.title,
    mergedAt: today(),
  });
  if (!merged.content.trim()) {
    return { ok: false, reason: "not_topic", message: "合并后的正文为空，已中止" };
  }

  const sources = unionIds(
    effectiveSources({
      sourceDocIds: parseStringArray(into.sourceDocIds),
      content: into.content,
    }),
    effectiveSources({ sourceDocIds: parseStringArray(from.sourceDocIds), content: from.content }),
  ).filter((id) => id !== fromDocId && id !== intoDocId);
  const autoIds = unionIds(
    parseStringArray(into.autoSourceDocIds),
    parseStringArray(from.autoSourceDocIds),
  ).filter((id) => sources.includes(id));
  const tags = normalizeTags([
    ...parseTags(into.tags),
    ...documentTopicTags({ tags: from.tags }),
  ]).slice(0, DOC_TAGS_MAX);
  const pinned = into.pinned || from.pinned;
  const batchId = `merge_${Date.now().toString(36)}`;

  const applied = await prisma.$transaction(async (tx) => {
    // 事务内复检：预览到确认之间两边都可能被改（转正 / 再合并）。
    const rows = (await tx.document.findMany({
      where: { ownerId, id: { in: [fromDocId, intoDocId] } },
      select: MERGE_DOC_SELECT,
    })) as MergeDocRow[];
    const freshFrom = rows.find((row) => row.id === fromDocId);
    const freshInto = rows.find((row) => row.id === intoDocId);
    if (!freshFrom || !freshInto) return null;
    if (freshFrom.mergedIntoDocId || freshInto.mergedIntoDocId) return null;

    // 合并前快照（unmerge 的恢复点）：只给 canonical 存一份。
    await tx.documentRevision.create({
      data: {
        documentId: intoDocId,
        content: freshInto.content,
        blocks: deriveDocumentBlocks(freshInto.content),
        note: `${MERGE_SNAPSHOT_NOTE}（并入 ${fromDocId}）`,
        authorId: actorId,
        chars: freshInto.content.length,
      },
    });

    await tx.document.update({
      where: { id: intoDocId },
      data: {
        content: merged.content,
        blocks: deriveDocumentBlocks(merged.content),
        searchText: buildSearchText({
          title: freshInto.title,
          content: merged.content,
          summary: undefined,
          tags,
        }),
        tags: JSON.stringify(tags),
        pinned,
        sourceDocIds: JSON.stringify(sources),
        autoSourceDocIds: JSON.stringify(autoIds),
        // 正文变了：语义字段的哈希判据失效，等待重新生成。
        semanticsHash: "",
      },
    });
    // 关系层双写（R2 铁律）：来源声明与正文同事务对齐。
    await syncDocumentSources(tx, intoDocId, sources, autoIds, "compile");

    await tx.documentRevision.create({
      data: {
        documentId: intoDocId,
        content: merged.content,
        blocks: deriveDocumentBlocks(merged.content),
        note: `${MERGE_RESULT_NOTE}（并入《${from.title}》）`,
        authorId: actorId,
        chars: merged.content.length,
      },
    });

    // 被并页 = 重定向页：只置字段，正文 / 版本 / 评论 / 双链全部保留。
    await tx.document.update({
      where: { id: fromDocId },
      data: { mergedIntoDocId: intoDocId },
    });

    // 索引节点：删掉并记审计（§4.5-6）。导航写路径只在 index-navigation 里。
    await removeTopicNodeInTx(tx, { ownerId, documentId: fromDocId, batchId, actorId });
    return { sources, merged };
  });

  if (!applied) {
    return { ok: false, reason: "already_merged", message: "这两篇主题页已被改动或合并，请刷新后重试" };
  }

  // 事务外派生：语义重排 / 双链 / 索引页 / 更新流（与其它写路径同款）。
  scheduleSemantics(intoDocId, 0);
  await syncDocumentLinks(intoDocId, ownerId, merged.content);
  await ensureIndexPage(ownerId);
  await recordContentUpdate({
    ownerId,
    documentId: intoDocId,
    docKind: TOPIC_DOC_KIND,
    inbox: false,
    before: {
      title: into.title,
      content: into.content,
      sourceDocIds: parseStringArray(into.sourceDocIds),
    },
    after: { title: into.title, content: merged.content, sourceDocIds: sources },
    via: "manual",
    actorId,
  });
  logEvent("wiki.topic.merge", {
    from: fromDocId,
    to: intoDocId,
    sources: sources.length,
    sections: merged.sectionsTouched.length,
    appended: merged.appended,
    conflicts: merged.conflicts,
    unmerge: 0,
  });

  return {
    ok: true,
    canonicalId: intoDocId,
    mergedDocId: fromDocId,
    sources: sources.length,
    appended: merged.appended,
    conflicts: merged.conflicts,
  };
}

async function loadMergePair(
  db: typeof prisma,
  ownerId: string,
  fromDocId: string,
  intoDocId: string,
): Promise<{ from: MergeDocRow; into: MergeDocRow } | { reason: MergeTopicsFailure; message: string }> {
  const rows = (await db.document.findMany({
    where: { ownerId, id: { in: [fromDocId, intoDocId] } },
    select: MERGE_DOC_SELECT,
  })) as MergeDocRow[];
  const from = rows.find((row) => row.id === fromDocId);
  const into = rows.find((row) => row.id === intoDocId);
  if (!from || !into) {
    return { reason: "not_found", message: "主题页不存在或不属于你" };
  }
  for (const row of [from, into]) {
    if (row.docKind !== TOPIC_DOC_KIND) {
      return { reason: "not_topic", message: `《${row.title}》不是主题页，不能合并` };
    }
    if (row.inbox) {
      return { reason: "draft", message: `《${row.title}》还是草稿：请先转正再合并` };
    }
    if (row.mergedIntoDocId) {
      return { reason: "already_merged", message: "这两篇里有一篇已经被合并，请刷新后重试" };
    }
  }
  return { from, into };
}

export interface UnmergeResult {
  ok: boolean;
  reason?: "not_found" | "not_merged" | "no_snapshot";
  message?: string;
  restoredDocId?: string;
  canonicalId?: string;
}

/**
 * 撤销一次合并：清重定向 + 用版本快照恢复 canonical 的合并前正文。
 *
 * 只恢复正文（来源 / 标签保留合并后的并集）——合并后 canonical 可能已经继续积累来源，
 * 整份回滚会把新来源一起丢掉；正文快照才是"合错了"真正要撤回的东西（§七-6）。
 */
export async function unmergeTopic(input: {
  ownerId: string;
  docId: string;
  actorId: string;
}): Promise<UnmergeResult> {
  const { ownerId, docId, actorId } = input;
  const row = (await prisma.document.findFirst({
    where: { ownerId, id: docId },
    select: MERGE_DOC_SELECT,
  })) as MergeDocRow | null;
  if (!row) return { ok: false, reason: "not_found", message: "主题页不存在" };
  if (!row.mergedIntoDocId) return { ok: false, reason: "not_merged", message: "这篇主题页没有被合并" };

  const canonicalId = row.mergedIntoDocId;
  // 只找「这一对」的合并前快照：同一目标页可能先后并入多篇，按 note 精确到被并页 id。
  const snapshot = await prisma.documentRevision.findFirst({
    where: {
      documentId: canonicalId,
      note: { startsWith: `${MERGE_SNAPSHOT_NOTE}（并入 ${docId}）` },
      content: { not: "" },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, content: true },
  });
  if (!snapshot) {
    return {
      ok: false,
      reason: "no_snapshot",
      message: "找不到这次合并前的正文快照，无法自动还原",
    };
  }
  const matched = snapshot;

  const canonical = await prisma.document.findFirst({
    where: { ownerId, id: canonicalId },
    select: { id: true, title: true, content: true, tags: true, sourceDocIds: true },
  });
  if (!canonical) return { ok: false, reason: "not_found", message: "目标主题页已被删除" };

  await prisma.$transaction(async (tx) => {
    await tx.document.update({
      where: { id: canonicalId },
      data: {
        content: matched.content,
        blocks: deriveDocumentBlocks(matched.content),
        searchText: buildSearchText({
          title: canonical.title,
          content: matched.content,
          summary: undefined,
          tags: parseTags(canonical.tags),
        }),
        semanticsHash: "",
      },
    });
    await tx.documentRevision.create({
      data: {
        documentId: canonicalId,
        content: matched.content,
        blocks: deriveDocumentBlocks(matched.content),
        note: `${MERGE_UNDO_NOTE}（撤销并入 ${docId}）`,
        authorId: actorId,
        chars: matched.content.length,
      },
    });
    await tx.document.update({
      where: { id: docId },
      data: { mergedIntoDocId: null },
    });
  });

  scheduleSemantics(canonicalId, 0);
  await syncDocumentLinks(canonicalId, ownerId, matched.content);
  // 被并页重新进入导航（只进已有同名索引，不新建索引）。
  await autoPlaceUnplacedTopics({ ownerId, documentIds: [docId], actorId });
  await ensureIndexPage(ownerId);
  await recordContentUpdate({
    ownerId,
    documentId: canonicalId,
    docKind: TOPIC_DOC_KIND,
    inbox: false,
    before: {
      title: canonical.title,
      content: canonical.content,
      sourceDocIds: parseStringArray(canonical.sourceDocIds),
    },
    after: {
      title: canonical.title,
      content: matched.content,
      sourceDocIds: parseStringArray(canonical.sourceDocIds),
    },
    via: "manual",
    actorId,
  });
  await recordWikiUpdate({
    ownerId,
    level: "topic",
    kind: "topic_edited",
    documentId: docId,
    detail: { via: "auto_undo" },
    actorId,
  });
  logEvent("wiki.topic.merge", {
    from: docId,
    to: canonicalId,
    sources: 0,
    sections: 0,
    appended: 0,
    conflicts: 0,
    unmerge: 1,
  });

  return { ok: true, restoredDocId: docId, canonicalId };
}
