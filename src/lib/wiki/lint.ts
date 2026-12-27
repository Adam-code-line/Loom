import { contentHash } from "./content-hash";
import { detectConflict, splitConflictParagraphs } from "./conflict";
import { normalizeTitle, titleSimilarity, TITLE_DUPLICATE_THRESHOLD } from "./title";
import {
  sourceSimilarity,
  TOPIC_SOURCE_JACCARD_MIN,
  TOPIC_SOURCE_MIN_OVERLAP,
} from "./topic-duplication";
import { isBriefDoc, isIndexDoc, isTopicDoc, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";

export { normalizeTitle, titleSimilarity, TITLE_DUPLICATE_THRESHOLD };


/**
 * 文档体检的纯逻辑（智库实施方案 P2，LINT 先事件留痕的拍板；A2 增三规则）。
 *
 * P2 回答三个问题——这份知识库里的文档"是否还活着、还连得上"：
 *   1. **孤立**：无标签 / 未分类 / 无溯源 / 无共享，四条占二即孤立
 *      （单条太常见不构成问题；Foam Orphans 的判据思路）；
 *   2. **语义缺失**：生成失败，或内容已改导致 AI 建议过期（与语义生成同一个
 *      哈希判据 lib/wiki/content-hash）；
 *   3. **引用失效**：主题页 sourceDocIds 里记录的源文档已不存在
 *      （wiki_upsert 落点写入，引用刻意不是外键——删除保留，由体检指出）。
 *
 * A2 增三条（lint_audit 任务预计算用，方案 §6.2）：
 *   4. **幽灵双链**：[[ ]] 写了但解析不到任何文档（DocumentLink.resolved=false）；
 *   5. **空壳主题页**：synthesis 页来源 ≤ 1 篇，大概率是空泛转述；
 *   6. **重复主题页**：标题近似（Dice ≥ 0.75）且（有向量时）向量 ≥ 0.9。
 *
 * P0/P1 增四条（Wiki 知识库能力补强方案）：
 *   7. **缺失互链**：共享标签/向量近邻但正文没有 [[对方]]，修复走 propose_links；
 *   8. **疑似矛盾**：共享标签的两篇文档里出现数值/极性/反义相反的说法，
 *      复用摄入侧同一个 detectConflict 判据（只报告，不裁决）；
 *   9. **索引页人工编辑**：derivedHash 与内容哈希不一致，自动维护已暂停；
 *  10. **主题页结构缺失**：结论/依据/待确认/相关主题小节不齐。
 *
 * 只诊断、不开药：本模块不写任何数据（调用方是 wiki-lint 脚本与 Agent
 * runner 的预计算；修复一律走 propose_* / 人签收）。
 *
 * 全部纯函数：verify/wiki-lint.test.ts 直测，不连库。
 */

/** 体检输入：脚本从 Document 行 + DocumentShare 算好传入（shared 是算好的布尔）。 */
/** 图片缺描述提示的阈值：少于这个数不值得单独列一条（零星补即可）。 */
export const MISSING_CAPTION_HINT_MIN = 3;

export interface LintDocInput {
  id: string;
  title: string;
  ownerId: string;
  /** 草稿不查语义（本来就不排程，报了全是噪音），其余照查。 */
  inbox: boolean;
  docKind: string;
  /** 有效标签（`tags`：人工 ∪ AI 自动采用，均算"有人认领"）。 */
  tags: string[];
  /** 有效标签（人工 ∪ AI 自动采用，均算"有人认领"）。 */
  sourceConversationId?: string | null;
  sourceMessageIds: string[];
  /** 已共享：发布（shareId）或存在 DocumentShare 授权行，任一即真。 */
  shared: boolean;
  semanticsStatus: string;
  semanticsHash: string;
  content: string;
  /** wiki_upsert 记录的源文档引用（人工文档为空数组）。 */
  sourceDocIds: string[];
  /** 未解析的出链标题（DocumentLink.resolved=false，A2 幽灵双链）。 */
  ghostLinkTitles?: string[];
  /** 文档代表向量（重复主题页判定用；缺失则只按标题判断）。 */
  docEmbedding?: number[] | null;
  /** 自动维护类文档（索引页）上次生成时的 content 哈希（P1-1 人改冻结）。 */
  derivedHash?: string;
  /**
   * 图片统计（P3「图片缺描述」）：该文档正式附图的张数与其中缺描述的张数。
   * 由调用方批量取数后填入，纯函数不查库；缺省视为 0。
   */
  imageStats?: { total: number; uncaptioned: number };
}

export type LintIssueKind =
  | "orphan"
  | "semantic"
  | "dangling_source"
  | "ghost_link"
  | "empty_topic"
  | "duplicate_topic"
  | "missing_link"
  | "conflict_suspect"
  | "index_manual"
  | "page_schema"
  | "images_missing_caption";

/**
 * 体检类型的展示顺序与中文名（唯一来源）：脚本、报告骨架、问题清单页共用，
 * 不在各消费端各写一份 `Record<string, string>`（B5 / §7.2-16 穷尽映射）。
 */
export const LINT_ISSUE_KINDS: readonly LintIssueKind[] = [
  "orphan",
  "semantic",
  "dangling_source",
  "ghost_link",
  "empty_topic",
  "duplicate_topic",
  "missing_link",
  "conflict_suspect",
  "index_manual",
  "page_schema",
  "images_missing_caption",
];

export const LINT_ISSUE_KIND_LABELS: Record<LintIssueKind, string> = {
  orphan: "孤立文档",
  semantic: "语义缺失",
  dangling_source: "引用失效",
  ghost_link: "幽灵双链",
  empty_topic: "空壳主题页",
  duplicate_topic: "重复主题页",
  missing_link: "缺失互链",
  conflict_suspect: "疑似矛盾",
  index_manual: "索引页人工编辑",
  page_schema: "主题页结构缺失",
  images_missing_caption: "图片缺描述",
};

/** 展示用标签：存储里读到未知 kind（旧数据）时原样显示，降级只在这里一处。 */
export function lintIssueKindLabel(kind: string): string {
  return (LINT_ISSUE_KIND_LABELS as Record<string, string>)[kind] ?? kind;
}


export interface LintIssue {
  kind: LintIssueKind;
  docId: string;
  title: string;
  ownerId: string;
  /** 文档分类快照：分档要用（孤立只有主题页可自动归位、幽灵双链只有索引页可重建）。 */
  docKind: string;
  /** 人话原因列表（直接进报告与事件）。 */
  reasons: string[];
  /** 成对问题（重复主题 / 缺失互链 / 疑似矛盾）的对端文档 id：稳定去重键的一半。 */
  relatedDocId?: string;
  /** 仅 kind="dangling_source"：已不存在的源文档 id。 */
  missingDocIds?: string[];
}

export interface LintReport {
  checked: number;
  issues: LintIssue[];
}

/** 孤立判定阈值：四条占二（方案 §五），一条不报。 */
export const ORPHAN_MIN_REASONS = 2;

/**
 * 孤立判据的逐条核对（导出是为了测试与报告能分别说清"占了哪几条"）。
 * 无标签 / 未分类 / 无溯源 / 无共享，全中的文档也不一定是问题——所以占二才报。
 */
export function orphanReasons(input: LintDocInput): string[] {
  // 索引页是自动维护的派生目录：没有标签/溯源是设计使然，不是孤立。
  if (isIndexDoc(input)) return [];
  const reasons: string[] = [];
  if (input.tags.length === 0) reasons.push("无标签");
  if (!input.docKind) reasons.push("未分类");
  if (!input.sourceConversationId && input.sourceMessageIds.length === 0) reasons.push("无溯源");
  if (!input.shared) reasons.push("无共享");
  return reasons;
}

/**
 * 语义缺失判据（与语义生成同一哈希判据）：
 *   - failed：生成失败过，用户一直没看到 AI 建议；
 *   - 哈希不一致：内容已改，AI 建议是基于旧版本的（检索用旧值照常工作，但该重生成了）；
 *   - 从未生成（非草稿却无哈希）：P0 之前的老文档常态，如实报"尚未生成"。
 * 草稿（inbox）跳过：§3.2 约定草稿不排语义生成。
 */
export function semanticReasons(input: LintDocInput): string[] {
  if (input.inbox) return [];
  // 索引页是纯派生内容，不排 AI 语义生成；"语义尚未生成"对它永远是误报。
  if (isIndexDoc(input)) return [];
  const reasons: string[] = [];
  if (input.semanticsStatus === "failed") reasons.push("语义生成失败");
  if (!input.semanticsHash) {
    reasons.push("语义字段尚未生成");
  } else if (input.semanticsHash !== contentHash(input.content)) {
    reasons.push("AI 语义过期（内容已改，建议重新生成）");
  }
  return reasons;
}

/** 引用失效：sourceDocIds 里已不存在的源文档 id（顺序保持落库顺序）。 */
export function danglingSourceIds(input: LintDocInput, existingIds: ReadonlySet<string>): string[] {
  return input.sourceDocIds.filter((id) => !existingIds.has(id));
}

/**
 * 索引页人改冻结判据（P1-1）：有 derivedHash 但内容哈希不一致 = 人工编辑过；
 * 没有 derivedHash 却有正文 = 旧页/人工页，自动维护同样不会覆盖。
 * 这不是"错误"，是自动维护停下来的信号，值得出现在体检报告里。
 */
export function indexManualReasons(input: LintDocInput): string[] {
  if (!isIndexDoc(input)) return [];
  if (!input.derivedHash) {
    return input.content.trim()
      ? ["索引页不是自动生成的（旧页或人工创建），自动维护不会覆盖"]
      : [];
  }
  if (input.derivedHash !== contentHash(input.content)) {
    return ["索引页已被人工编辑，自动维护已暂停（可在 Wiki 首页恢复自动维护）"];
  }
  return [];
}

/** 主题页结构约定的必备小节（P1-2）：结论 / 依据 / 待确认 / 相关主题。 */
export const TOPIC_PAGE_SECTIONS = ["## 结论", "## 依据", "## 待确认", "## 相关主题"] as const;

/**
 * 主题页结构校验（P1-2）：只查必备小节是否齐全，不判断内容质量、
 * 不改正文、不阻断保存。缺失项直接进体检报告，修复走 propose_edit。
 */
export function topicPageSchemaReasons(input: LintDocInput): string[] {
  if (input.docKind !== TOPIC_DOC_KIND) return [];
  const missing = TOPIC_PAGE_SECTIONS.filter((heading) => !input.content.includes(heading));
  if (missing.length === 0) return [];
  return [`主题页缺少必备小节：${missing.join(" / ")}（约定见主题页写作规范）`];
}

/* ---------------------- A2 新增规则：幽灵双链 / 空壳主题 / 重复主题 ---------------------- */

/** 幽灵双链：[[ ]] 写了出去，但没有任何文档标题能解析（派生表 resolved=false）。 */
export function ghostLinkReasons(input: LintDocInput): string[] {
  return (input.ghostLinkTitles ?? []).map((title) => `幽灵双链：[[${title}]] 没有对应文档`);
}

/** 空壳主题页阈值：来源 ≤ 1 篇（含 0）——素材太少，页面大概率是空泛的转述。 */
export const EMPTY_TOPIC_MAX_SOURCES = 1;

/** 空壳主题页：只查 synthesis（主题页/整理页），普通笔记不报。 */
export function emptyTopicReasons(input: LintDocInput): string[] {
  if (input.docKind !== TOPIC_DOC_KIND) return [];
  if (input.sourceDocIds.length > EMPTY_TOPIC_MAX_SOURCES) return [];
  return [`主题页只有 ${input.sourceDocIds.length} 个来源文档（至少 2 篇才算有支撑）`];
}

/** 重复主题页的向量门槛（方案 §6.2：标题近似 + 向量 ≥ 0.9）。 */
export const DUPLICATE_TOPIC_VECTOR_MIN = 0.9;

/** 余弦相似度（维度不一致 / 全零向量记 0——向量坏了不该误报重复）。 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export interface TopicDuplicate {
  aId: string;
  aTitle: string;
  bId: string;
  bTitle: string;
  titleScore: number;
  /** null = 至少一侧没有向量，仅按标题判断。 */
  vectorScore: number | null;
  /** 命中判据：source = 来源集合重合（新增）；title = 标题近似（+ 向量否决）。 */
  matchedBy: "source" | "title";
  /** 来源交集篇数与 Jaccard（问题原因里如实展示）。 */
  sourceOverlap: number;
  sourceJaccard: number;
}

/**
 * 重复主题页：两两比较 synthesis 页。
 *
 * 两路判据（主题页重复编译防护方案 §4.4）：
 *   1. **来源重合**：有效来源 Jaccard ≥ 0.8 且交集 ≥ 2 —— 标题毫不相似的同源页也能抓到；
 *   2. **标题近似**（≥ 0.75）且（有向量时）向量 ≥ 0.9；有向量但低于门槛 =
 *      同题不同内容，**不报**（向量是否决权，不是补充证据）。
 *
 * 刻意**不加**「标签 Jaccard」判据：同标签、来源不相交的两篇主题页是合法共存，
 * 把它做成 L1 问题会让误报直接变成待签收的合并提案。O(n²) 只比标题与集合，
 * 余弦只在标题命中后才算——200 篇主题页也在毫秒级。
 */
export function findDuplicateTopics(inputs: readonly LintDocInput[]): TopicDuplicate[] {
  const topics = inputs.filter((input) => input.docKind === TOPIC_DOC_KIND);
  const out: TopicDuplicate[] = [];
  for (let i = 0; i < topics.length; i += 1) {
    for (let j = i + 1; j < topics.length; j += 1) {
      const a = topics[i];
      const b = topics[j];
      const titleScore = titleSimilarity(a.title, b.title);
      const source = sourceSimilarity(a.sourceDocIds, b.sourceDocIds);
      const bySource =
        source.overlap >= TOPIC_SOURCE_MIN_OVERLAP && source.jaccard >= TOPIC_SOURCE_JACCARD_MIN;
      if (bySource) {
        out.push({
          aId: a.id,
          aTitle: a.title,
          bId: b.id,
          bTitle: b.title,
          titleScore,
          vectorScore: null,
          matchedBy: "source",
          sourceOverlap: source.overlap,
          sourceJaccard: source.jaccard,
        });
        continue;
      }
      if (titleScore < TITLE_DUPLICATE_THRESHOLD) continue;
      let vectorScore: number | null = null;
      if (a.docEmbedding?.length && b.docEmbedding?.length) {
        vectorScore = cosineSimilarity(a.docEmbedding, b.docEmbedding);
        if (vectorScore < DUPLICATE_TOPIC_VECTOR_MIN) continue;
      }
      out.push({
        aId: a.id,
        aTitle: a.title,
        bId: b.id,
        bTitle: b.title,
        titleScore,
        vectorScore,
        matchedBy: "title",
        sourceOverlap: source.overlap,
        sourceJaccard: source.jaccard,
      });
    }
  }
  return out;
}

/* ---------- P0 新增：缺失互链 / 疑似矛盾（Wiki 能力补强方案） ---------- */

/** 缺失互链的向量门槛：近邻足够像才建议互链（共享标签不受此限）。 */
export const MISSING_LINK_VECTOR_MIN = 0.82;
/** 关系类规则的参与文档上限：个人规模足够，避免 O(n²) 在异常库上失控。 */
export const MAX_RELATION_DOCS = 200;
/** 矛盾检测每篇最多比较的段落数（正文开头为主，结论通常在前部）。 */
const MAX_CONFLICT_PARAGRAPHS = 60;

function documentTags(doc: LintDocInput): string[] {
  const set = new Set<string>();
  for (const raw of doc.tags) {
    const tag = raw.trim().toLowerCase();
    if (tag) set.add(tag);
  }
  return [...set];
}

/** 正文里是否已经出现指向该标题的双链（含别名/锚点写法）。 */
function hasWikiLink(content: string, title: string): boolean {
  const target = title.trim();
  if (!target) return false;
  return (
    content.includes(`[[${target}]]`) ||
    content.includes(`[[${target}|`) ||
    content.includes(`[[${target}#`)
  );
}

export interface MissingLink {
  aId: string;
  aTitle: string;
  bId: string;
  bTitle: string;
  sharedTags: string[];
  /** null = 至少一侧没有向量，仅按共享标签判断。 */
  vectorScore: number | null;
}

/**
 * 缺失互链：两篇正式文档明显相关（共享主题标签，或向量 ≥ 0.82），
 * 但任一方向都没有 `[[对方标题]]`。
 *
 * 只建议、不写入；修复走既有 `propose_links`（写入文末「## 相关主题」）。
 */
export function findMissingLinks(inputs: readonly LintDocInput[]): MissingLink[] {
  const docs = inputs
    .filter((doc) => !doc.inbox && !isIndexDoc(doc))
    .slice(0, MAX_RELATION_DOCS);
  const out: MissingLink[] = [];
  for (let i = 0; i < docs.length; i += 1) {
    for (let j = i + 1; j < docs.length; j += 1) {
      const a = docs[i];
      const b = docs[j];
      if (a.id === b.id || a.title.trim() === b.title.trim()) continue;
      const tagsA = new Set(documentTags(a));
      const sharedTags = documentTags(b).filter((tag) => tagsA.has(tag));
      let vectorScore: number | null = null;
      if (a.docEmbedding?.length && b.docEmbedding?.length) {
        vectorScore = cosineSimilarity(a.docEmbedding, b.docEmbedding);
      }
      const related =
        sharedTags.length > 0 || (vectorScore !== null && vectorScore >= MISSING_LINK_VECTOR_MIN);
      if (!related) continue;
      if (hasWikiLink(a.content, b.title) || hasWikiLink(b.content, a.title)) continue;
      out.push({ aId: a.id, aTitle: a.title, bId: b.id, bTitle: b.title, sharedTags, vectorScore });
    }
  }
  return out;
}

export interface ConflictSuspect {
  aId: string;
  aTitle: string;
  bId: string;
  bTitle: string;
  detail: string;
}

/**
 * 疑似矛盾：只在「共享主题标签」的正式文档之间比段落（成本可控）。
 * 复用摄入侧同一个 `detectConflict`，避免"摄入时判矛盾、体检时判不出"的口径漂移。
 */
export function findConflictSuspects(inputs: readonly LintDocInput[]): ConflictSuspect[] {
  const docs = inputs
    .filter(
      (doc) =>
        !doc.inbox && !isIndexDoc(doc) && !isBriefDoc(doc) && doc.content.trim().length > 0,
    )
    .slice(0, MAX_RELATION_DOCS);
  const out: ConflictSuspect[] = [];
  for (let i = 0; i < docs.length; i += 1) {
    for (let j = i + 1; j < docs.length; j += 1) {
      const a = docs[i];
      const b = docs[j];
      if (a.id === b.id) continue;
      // 主题页与它声明的来源文档是派生关系，复述差异不算独立矛盾。
      const derivedFromEachOther =
        (a.docKind === TOPIC_DOC_KIND && a.sourceDocIds.includes(b.id)) ||
        (b.docKind === TOPIC_DOC_KIND && b.sourceDocIds.includes(a.id));
      if (derivedFromEachOther) continue;
      const tagsA = new Set(documentTags(a));
      if (!documentTags(b).some((tag) => tagsA.has(tag))) continue;
      const parasA = splitConflictParagraphs(a.content).slice(0, MAX_CONFLICT_PARAGRAPHS);
      const parasB = splitConflictParagraphs(b.content).slice(0, MAX_CONFLICT_PARAGRAPHS);
      let found: { detail: string } | null = null;
      for (const pa of parasA) {
        for (const pb of parasB) {
          const signal = detectConflict(pa, pb);
          if (signal) {
            found = { detail: signal.detail };
            break;
          }
        }
        if (found) break;
      }
      if (found) {
        out.push({
          aId: a.id,
          aTitle: a.title,
          bId: b.id,
          bTitle: b.title,
          detail: found.detail,
        });
      }
    }
  }
  return out;
}

/** 全量体检：十张清单一次算完，不碰库。 */
export function lintWiki(inputs: LintDocInput[], existingIds: ReadonlySet<string>): LintReport {
  const issues: LintIssue[] = [];
  // 图片统计按文档索引一次，供主题页跨来源汇总（避免每个主题再扫一遍）。
  const imageStatsById = new Map(
    inputs
      .filter((input) => input.imageStats)
      .map((input) => [input.id, input.imageStats as { total: number; uncaptioned: number }] as const),
  );
  for (const input of inputs) {
    const orphan = orphanReasons(input);
    if (orphan.length >= ORPHAN_MIN_REASONS) {
      issues.push({
        kind: "orphan",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
        docKind: input.docKind,
        reasons: orphan,
      });
    }
    const semantic = semanticReasons(input);
    if (semantic.length > 0) {
      issues.push({
        kind: "semantic",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
        docKind: input.docKind,
        reasons: semantic,
      });
    }
    const missing = danglingSourceIds(input, existingIds);
    if (missing.length > 0) {
      issues.push({
        kind: "dangling_source",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
        docKind: input.docKind,
        reasons: missing.map((id) => `引用的源文档不存在：${id}`),
        missingDocIds: missing,
      });
    }
    const ghost = ghostLinkReasons(input);
    if (ghost.length > 0) {
      issues.push({
        kind: "ghost_link",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
        docKind: input.docKind,
        reasons: ghost,
      });
    }
    const empty = emptyTopicReasons(input);
    if (empty.length > 0) {
      issues.push({
        kind: "empty_topic",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
        docKind: input.docKind,
        reasons: empty,
      });
    }
    const indexManual = indexManualReasons(input);
    if (indexManual.length > 0) {
      issues.push({
        kind: "index_manual",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
        docKind: input.docKind,
        reasons: indexManual,
      });
    }
    const schema = topicPageSchemaReasons(input);
    if (schema.length > 0) {
      issues.push({
        kind: "page_schema",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
        docKind: input.docKind,
        reasons: schema,
      });
    }
    // 图片缺描述（P3）：主题页来源文档的正式附图里，缺描述的多到值得补一轮。
    // 只提示、不自动调用视觉模型（补描述按张计费，必须人点）。
    if (isTopicDoc(input) && input.sourceDocIds.length > 0) {
      const uncaptioned = input.sourceDocIds.reduce(
        (sum, id) => sum + (imageStatsById.get(id)?.uncaptioned ?? 0),
        0,
      );
      if (uncaptioned >= MISSING_CAPTION_HINT_MIN) {
        issues.push({
          kind: "images_missing_caption",
          docId: input.id,
          title: input.title,
          ownerId: input.ownerId,
          docKind: input.docKind,
          reasons: [
            `来源文档有 ${uncaptioned} 张图还没有描述（可在画廊筛选「缺描述」逐张生成）`,
          ],
        });
      }
    }
  }
  // 重复主题是成对关系：两侧各记一条（报告与提案都按文档组织）。
  const byId = new Map(inputs.map((input) => [input.id, input]));
  for (const dup of findDuplicateTopics(inputs)) {
    const scoreText =
      dup.matchedBy === "source"
        ? `来源重合 ${dup.sourceOverlap} 篇（Jaccard ${dup.sourceJaccard.toFixed(2)}）`
        : `标题相似 ${dup.titleScore.toFixed(2)}` +
          (dup.vectorScore === null ? "，仅按标题判断" : `，向量 ${dup.vectorScore.toFixed(3)}`);
    for (const [self, other] of [
      [dup.aId, dup] as const,
      [dup.bId, dup] as const,
    ]) {
      const input = byId.get(self);
      if (!input) continue;
      const counterpart = self === dup.aId ? { id: dup.bId, title: dup.bTitle } : { id: dup.aId, title: dup.aTitle };
      issues.push({
        kind: "duplicate_topic",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
        docKind: input.docKind,
        relatedDocId: counterpart.id,
        reasons: [`与《${counterpart.title}》（${counterpart.id}）疑似重复主题页（${scoreText}）`],
      });
    }
  }
  // 缺失互链：成对关系，两侧各记一条；修复走 propose_links（不自动写）。
  for (const link of findMissingLinks(inputs)) {
    const evidence =
      link.sharedTags.length > 0
        ? `共享标签「${link.sharedTags.slice(0, 3).join("、")}」`
        : `向量相似 ${link.vectorScore?.toFixed(2) ?? "—"}`;
    for (const [self, otherId, otherTitle] of [
      [link.aId, link.bId, link.bTitle] as const,
      [link.bId, link.aId, link.aTitle] as const,
    ]) {
      const input = byId.get(self);
      if (!input) continue;
      issues.push({
        kind: "missing_link",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
        docKind: input.docKind,
        relatedDocId: otherId,
        reasons: [
          `与《${otherTitle}》（${otherId}）${evidence}，但正文没有互链（建议在「## 相关主题」补 [[${otherTitle}]]）`,
        ],
      });
    }
  }

  // 疑似矛盾：只在共享标签的正式文档之间比段落，两侧各记一条。
  for (const suspect of findConflictSuspects(inputs)) {
    for (const [self, otherId, otherTitle] of [
      [suspect.aId, suspect.bId, suspect.bTitle] as const,
      [suspect.bId, suspect.aId, suspect.aTitle] as const,
    ]) {
      const input = byId.get(self);
      if (!input) continue;
      issues.push({
        kind: "conflict_suspect",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
        docKind: input.docKind,
        relatedDocId: otherId,
        reasons: [`与《${otherTitle}》（${otherId}）可能存在矛盾：${suspect.detail}`],
      });
    }
  }

  return { checked: inputs.length, issues };
}
