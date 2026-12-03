import { contentHash } from "./content-hash";

/**
 * 文档体检的纯逻辑（智库实施方案 P2，LINT 先事件留痕的拍板；A2 增三规则）。
 *
 * P2 回答三个问题——这份知识库里的文档"是否还活着、还连得上"：
 *   1. **孤儿**：无标签 / 未分类 / 无溯源 / 无共享，四条占二即孤立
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
 * 只诊断、不开药：本模块不写任何数据（调用方是 wiki-lint 脚本与 Agent
 * runner 的预计算；修复一律走 propose_* / 人签收）。
 *
 * 全部纯函数：verify/wiki-lint.test.ts 直测，不连库。
 */

/** 体检输入：脚本从 Document 行 + DocumentShare 算好传入（shared 是算好的布尔）。 */
export interface LintDocInput {
  id: string;
  title: string;
  ownerId: string;
  /** 草稿不查语义（本来就不排程，报了全是噪音），其余照查。 */
  inbox: boolean;
  docKind: string;
  /** 人工标签——AI 建议标签（aiTags）不算：建议不是承诺，不构成"有人认领"。 */
  tags: string[];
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
}

export type LintIssueKind =
  | "orphan"
  | "semantic"
  | "dangling_source"
  | "ghost_link"
  | "empty_topic"
  | "duplicate_topic";

export interface LintIssue {
  kind: LintIssueKind;
  docId: string;
  title: string;
  ownerId: string;
  /** 人话原因列表（直接进报告与事件）。 */
  reasons: string[];
  /** 仅 kind="dangling_source"：已不存在的源文档 id。 */
  missingDocIds?: string[];
}

export interface LintReport {
  checked: number;
  issues: LintIssue[];
}

/** 孤儿判定阈值：四条占二（方案 §五），一条不报。 */
export const ORPHAN_MIN_REASONS = 2;

/**
 * 孤儿判据的逐条核对（导出是为了测试与报告能分别说清"占了哪几条"）。
 * 无标签 / 未分类 / 无溯源 / 无共享，全中的文档也不一定是问题——所以占二才报。
 */
export function orphanReasons(input: LintDocInput): string[] {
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

/* ---------------------- A2 新增规则：幽灵双链 / 空壳主题 / 重复主题 ---------------------- */

/** 幽灵双链：[[ ]] 写了出去，但没有任何文档标题能解析（派生表 resolved=false）。 */
export function ghostLinkReasons(input: LintDocInput): string[] {
  return (input.ghostLinkTitles ?? []).map((title) => `幽灵双链：[[${title}]] 没有对应文档`);
}

/** 空壳主题页阈值：来源 ≤ 1 篇（含 0）——素材太少，页面大概率是空泛的转述。 */
export const EMPTY_TOPIC_MAX_SOURCES = 1;

/** 空壳主题页：只查 synthesis（主题页/整理页），普通笔记不报。 */
export function emptyTopicReasons(input: LintDocInput): string[] {
  if (input.docKind !== "synthesis") return [];
  if (input.sourceDocIds.length > EMPTY_TOPIC_MAX_SOURCES) return [];
  return [`主题页只有 ${input.sourceDocIds.length} 个来源文档（至少 2 篇才算有支撑）`];
}

/** 标题相似度门槛（Dice 系数；归一化后相同直接记 1）。 */
export const TITLE_DUPLICATE_THRESHOLD = 0.75;

/** 重复主题页的向量门槛（方案 §6.2：标题近似 + 向量 ≥ 0.9）。 */
export const DUPLICATE_TOPIC_VECTOR_MIN = 0.9;

function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

/**
 * 标题相似度：归一化后相同记 1；否则按字符 bigram 的 Dice 系数。
 * 单字标题没有 bigram，退化为 0（避免"前"与"钱"被报成重复）。
 */
export function titleSimilarity(a: string, b: string): number {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const grams = (s: string): Set<string> => {
    const out = new Set<string>();
    for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2));
    return out;
  };
  const ga = grams(na);
  const gb = grams(nb);
  if (ga.size === 0 || gb.size === 0) return 0;
  let inter = 0;
  for (const g of ga) if (gb.has(g)) inter += 1;
  return (2 * inter) / (ga.size + gb.size);
}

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
}

/**
 * 重复主题页：两两比较 synthesis 页。
 * 判据 = 标题近似（≥ 0.75）且（有向量时）向量 ≥ 0.9；有向量但低于门槛 =
 * 同题不同内容，**不报**（向量是否决权，不是补充证据）。O(n²) 只比标题，
 * 余弦只在标题命中后才算——200 篇主题页也在毫秒级。
 */
export function findDuplicateTopics(inputs: readonly LintDocInput[]): TopicDuplicate[] {
  const topics = inputs.filter((input) => input.docKind === "synthesis");
  const out: TopicDuplicate[] = [];
  for (let i = 0; i < topics.length; i += 1) {
    for (let j = i + 1; j < topics.length; j += 1) {
      const a = topics[i];
      const b = topics[j];
      const titleScore = titleSimilarity(a.title, b.title);
      if (titleScore < TITLE_DUPLICATE_THRESHOLD) continue;
      let vectorScore: number | null = null;
      if (a.docEmbedding?.length && b.docEmbedding?.length) {
        vectorScore = cosineSimilarity(a.docEmbedding, b.docEmbedding);
        if (vectorScore < DUPLICATE_TOPIC_VECTOR_MIN) continue;
      }
      out.push({ aId: a.id, aTitle: a.title, bId: b.id, bTitle: b.title, titleScore, vectorScore });
    }
  }
  return out;
}

/** 全量体检：六张清单一次算完，不碰库。 */
export function lintWiki(inputs: LintDocInput[], existingIds: ReadonlySet<string>): LintReport {
  const issues: LintIssue[] = [];
  for (const input of inputs) {
    const orphan = orphanReasons(input);
    if (orphan.length >= ORPHAN_MIN_REASONS) {
      issues.push({
        kind: "orphan",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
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
        reasons: empty,
      });
    }
  }
  // 重复主题是成对关系：两侧各记一条（报告与提案都按文档组织）。
  const byId = new Map(inputs.map((input) => [input.id, input]));
  for (const dup of findDuplicateTopics(inputs)) {
    const scoreText =
      `标题相似 ${dup.titleScore.toFixed(2)}` +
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
        reasons: [`与《${counterpart.title}》（${counterpart.id}）疑似重复主题页（${scoreText}）`],
      });
    }
  }
  return { checked: inputs.length, issues };
}
