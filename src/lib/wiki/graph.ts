/**
 * 知识图谱的数据层（智库可感知方案 阶段二）。
 *
 * 红线：**边是真实派生的，不造假**。三种边各有数据源——
 *   1. cite（引用，实线粗）：`sourceDocIds`（wiki_upsert 落库的整理溯源）；
 *   2. tag（标签共现，虚线细）：tags ∪ aiTags 交集 ≥ 1；
 *   3. similar（语义相似，细淡）：`docEmbedding` 余弦 ≥ 阈值（P1 已有的列）。
 *
 * 纯函数不碰 prisma：API 层负责取数与裁剪（节点上限），这里只管从
 * 文档行推图谱。P3 双链落地后 `[[ ]]` 链接升级为第一类边，本文件的
 * 输出形状就是它的数据契约。
 */

import { cosineSimilarity } from "@/lib/context/embedding";
import { isIndexDoc, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";

export interface GraphNode {
  id: string;
  title: string;
  /**
   * 节点形态：主题层（主题/索引/待编译/未归档）与文档层（编译知识/普通文档/草稿）。
   * 主题层的四种形态由 `lib/wiki/topic-graph.ts` 产出，文档层的四种由
   * `buildWikiGraph` 产出——同一份客户端渲染逻辑两处共用。
   */
  kind: "synthesis" | "index" | "doc" | "draft" | "topic" | "pending" | "unfiled";
  summary: string;
  /** 分层图谱：节点属于主题层还是文档层（文档平铺视图不填）。 */
  layer?: "topic" | "doc";
  /** 主题/待编译/未归档：来源数或文档数。 */
  docCount?: number;
  /** 文档节点：所属主题 id（主主题在前）。 */
  topicIds?: string[];
  /** 待编译节点：簇标签（下发 wiki_compile 用）。 */
  tag?: string;
  /** 待编译/未归档节点：抽屉里列出的文档 id。 */
  docIds?: string[];
}

export type GraphLinkType =
  | "cite"
  | "tag"
  | "similar"
  | "link"
  /** 分层图谱：主题 → 来源文档（强归属）。 */
  | "member-strong"
  /** 分层图谱：主题 → 同标签文档（弱归属）。 */
  | "member-weak"
  /** 分层图谱：主题页之间的 [[双链]]。 */
  | "topic-link"
  /** 分层图谱：两个主题共享来源比例 ≥ 0.2。 */
  | "topic-shared-source"
  /** 分层图谱：两个主题共享主题标签。 */
  | "topic-shared-tag"
  /** 分层图谱：未归档虚拟节点 → 文档。 */
  | "unfiled-member"
  /**
   * 分层图谱：父索引 → 子索引 / 主题（统一索引树的层级边）。
   * 与 member-strong（主题 → 来源文档）及横向主题边分开，避免把
   * 「父索引」误读成「正文引用了子主题」。
   */
  | "index-parent";

export interface GraphLink {
  source: string;
  target: string;
  type: GraphLinkType;
  /** 分层图谱的边层级；文档平铺视图不填。hierarchy = 索引树层级边。 */
  layer?: "topic" | "cross" | "doc" | "hierarchy";
}

export interface WikiGraph {
  nodes: GraphNode[];
  links: GraphLink[];
}

/** API 层传进来的文档行形状（只带图谱需要的字段；JSON 列可能还是原始串）。 */
export interface GraphDocInput {
  id: string;
  title: string;
  summary: string;
  docKind: string;
  inbox: boolean;
  sourceDocIds?: string | string[];
  tags?: string | string[];
  aiTags?: string | string[];
  docEmbedding?: string | null;
}

/** 语义相似阈值：标题+摘要的文档级向量，0.75 以上才值得画一条线（保守值，宁缺毋滥）。 */
export const GRAPH_SIMILAR_THRESHOLD = 0.75;
/** 语义相似最多计算多少篇：两两余弦是 O(n²)，200 篇 ≈ 2 万对，毫秒级。 */
export const GRAPH_EMBED_CAP = 200;

/** 节点形态：编译知识两类按 docKind，草稿按 inbox，其余是普通文档。 */
function nodeKind(doc: GraphDocInput): GraphNode["kind"] {
  if (doc.inbox) return "draft";
  if (doc.docKind === TOPIC_DOC_KIND) return "synthesis";
  if (isIndexDoc(doc)) return "index";
  return "doc";
}

/** 安全解析 JSON 字符串数组（tags / aiTags / sourceDocIds 同款存储）。 */
function parseStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === "string");
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

/** 标签集合：人工 ∪ AI 建议，小写归一（"AI" 与 "ai" 是同一个标签）。 */
function tagSet(doc: GraphDocInput): Set<string> {
  return new Set(
    [...parseStringArray(doc.tags), ...parseStringArray(doc.aiTags)].map((t) =>
      t.trim().toLowerCase(),
    ).filter((t) => t.length > 0),
  );
}

/** 两篇文档有没有共现标签（交集 ≥ 1；用小集合遍历大集合省一点）。 */
function shareTag(a: Set<string>, b: Set<string>): boolean {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const t of small) {
    if (big.has(t)) return true;
  }
  return false;
}

/**
 * 从文档行构建图谱。输入顺序无关：输出节点保持输入顺序，边去重
 * （同类型同对只留一条）。不校验存在性以外的数据——孤儿引用（指向
 * 已删文档）被静默丢弃，那是体检（LINT）的职责，图谱只画存在的。
 */
export function buildWikiGraph(
  docs: GraphDocInput[],
  options: {
    similarityThreshold?: number;
    embedCap?: number;
    /** [[ 双链边（P3）：DocumentLink 派生表的 resolved 行，方向 source→target。 */
    explicitLinks?: Array<{ sourceId: string; targetId: string }>;
  } = {},
): WikiGraph {
  const threshold = options.similarityThreshold ?? GRAPH_SIMILAR_THRESHOLD;
  const embedCap = options.embedCap ?? GRAPH_EMBED_CAP;

  const nodes: GraphNode[] = docs.map((doc) => ({
    id: doc.id,
    title: doc.title,
    kind: nodeKind(doc),
    summary: doc.summary,
  }));

  const links: GraphLink[] = [];
  const seen = new Set<string>();
  const push = (source: string, target: string, type: GraphLinkType) => {
    // cite / tag / similar 是无向语义（同对去重）；link（P3 双链）是**有向**
    // 引用——A 写了 [[B]] 不等于 B 写了 [[A]]，按方向去重。
    const dedupeKey =
      type === "link"
        ? `${type}|${source}|${target}`
        : `${type}|${[source, target].sort().join("|")}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    links.push({ source, target, type });
  };

  const byId = new Map(docs.map((d) => [d.id, d]));
  const tagSets = docs.map((doc) => ({ id: doc.id, tags: tagSet(doc) }));

  // 引用边：wiki_upsert 写下的 sourceDocIds，指向库里存在的文档。
  for (const doc of docs) {
    for (const targetId of parseStringArray(doc.sourceDocIds)) {
      if (targetId !== doc.id && byId.has(targetId)) {
        push(doc.id, targetId, "cite");
      }
    }
  }

  // 标签共现边：O(n²) 但只比集合大小，500 篇 ≈ 12.5 万次 Set 查询，毫秒级。
  for (let i = 0; i < tagSets.length; i++) {
    for (let j = i + 1; j < tagSets.length; j++) {
      if (tagSets[i].tags.size === 0 || tagSets[j].tags.size === 0) continue;
      if (shareTag(tagSets[i].tags, tagSets[j].tags)) {
        push(tagSets[i].id, tagSets[j].id, "tag");
      }
    }
  }

  // 语义相似边：只对有向量的文档两两算余弦，超上限截断（按输入顺序，
  // API 层已按 updatedAt 排序——留最近整理的）。
  const embedded = docs
    .map((doc) => ({
      id: doc.id,
      vector: doc.docEmbedding ? parseEmbedding(doc.docEmbedding) : null,
    }))
    .filter((x): x is { id: string; vector: number[] } => x.vector !== null)
    .slice(0, embedCap);
  for (let i = 0; i < embedded.length; i++) {
    for (let j = i + 1; j < embedded.length; j++) {
      const score = cosineSimilarity(embedded[i].vector, embedded[j].vector);
      if (score >= threshold) {
        push(embedded[i].id, embedded[j].id, "similar");
      }
    }
  }

  // 显式双链（P3）：第一类边——用户亲手写的关联，置信度高于一切派生边。
  // 两端都必须在本图节点集里（孤儿链接静默丢，与 cite 同口径）。
  for (const l of options.explicitLinks ?? []) {
    if (l.sourceId === l.targetId) continue;
    if (byId.has(l.sourceId) && byId.has(l.targetId)) {
      push(l.sourceId, l.targetId, "link");
    }
  }

  return { nodes, links };
}

/** 解析 docEmbedding（JSON 浮点数组）；空/坏返回 null。 */
function parseEmbedding(raw: string): number[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const vector = parsed.filter((x): x is number => typeof x === "number");
    return vector.length > 0 ? vector : null;
  } catch {
    return null;
  }
}
