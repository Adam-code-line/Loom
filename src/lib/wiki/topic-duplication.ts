import { extractDocIdRefs } from "./doc-id-refs";
import { TITLE_DUPLICATE_THRESHOLD, titleSimilarity } from "./title";

/**
 * 主题页「身份」的唯一定义（docs/04-知识区与Wiki/主题页重复编译防护与合并方案.md §三/§四）。
 *
 * 一句话：主题页的身份是**有效来源集合**，不是标题。两篇来源高度重叠就是同一份
 * 知识的两种写法——覆盖判定、签收闸、体检三处必须用同一份相似度口径，否则
 * 「素材判了覆盖、签收又建了一篇」会继续发生。
 *
 * 纯函数、零 IO：precompute / review / lint / 合并服务都只消费这里，
 * 不各写一套 Jaccard（§7.2-14/15）。verify 直测。
 */

/** 来源集合的 Jaccard 门槛：≥ 该值只能并入，不能新建。 */
export const TOPIC_SOURCE_JACCARD_MIN = 0.8;
/** 交集下限：2 篇以下的小集合偶然重合不算同一主题。 */
export const TOPIC_SOURCE_MIN_OVERLAP = 2;
/** 覆盖判定的包含度门槛：簇内 ≥ 80% 文档已被某页声明即为覆盖。 */
export const TOPIC_CLUSTER_CONTAINMENT_MIN = 0.8;
/**
 * 巨页保护：命中页的来源数不得超过簇成员数的 3 倍。
 * 没有这条，一个 100 来源的主题页会「包含」任意小簇的 100%，把所有新主题都吞掉。
 */
export const TOPIC_MEGA_PAGE_RATIO = 3;

/** 主题页候选的最小形状（页面 / 待签收提案 / 未转正草稿）。 */
export interface TopicSourceRef {
  sourceDocIds?: readonly string[];
  content?: string;
}

/** 有效来源：声明 ∪ 正文 `[doc_x]` 引用（去重、保序、去空白）。 */
export function effectiveSources(ref: TopicSourceRef): string[] {
  const out = new Set<string>();
  for (const id of ref.sourceDocIds ?? []) {
    const value = id.trim();
    if (value) out.add(value);
  }
  if (ref.content) {
    for (const id of extractDocIdRefs(ref.content)) out.add(id);
  }
  return [...out];
}

function idSet(ids: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const id of ids) {
    const value = id.trim();
    if (value) set.add(value);
  }
  return set;
}

export interface SourceSimilarity {
  /** 交集大小。 */
  overlap: number;
  /** 交集 / 并集（两边都空记 0）。 */
  jaccard: number;
  /** 左侧被右侧覆盖的比例（交集 / |left|；left 为空记 0）。 */
  containmentLeft: number;
  /** 右侧被左侧覆盖的比例（交集 / |right|；right 为空记 0）。 */
  containmentRight: number;
}

/** 两个来源集合的相似度（纯函数，顺序无关）。 */
export function sourceSimilarity(
  left: readonly string[],
  right: readonly string[],
): SourceSimilarity {
  const a = idSet(left);
  const b = idSet(right);
  let overlap = 0;
  for (const id of a) if (b.has(id)) overlap += 1;
  const union = a.size + b.size - overlap;
  return {
    overlap,
    jaccard: union === 0 ? 0 : overlap / union,
    containmentLeft: a.size === 0 ? 0 : overlap / a.size,
    containmentRight: b.size === 0 ? 0 : overlap / b.size,
  };
}

/** 单侧包含度：subset 有多少落在 superset 里（subset 为空记 0）。 */
export function containment(subset: readonly string[], superset: readonly string[]): number {
  return sourceSimilarity(subset, superset).containmentLeft;
}

/**
 * 是否「来源重合到不能新建」：交集 ≥ 2 且 Jaccard ≥ 0.8。
 * 覆盖判定、签收闸、体检都调它，阈值不再各写一份。
 */
export function isSourceDuplicate(left: readonly string[], right: readonly string[]): boolean {
  const sim = sourceSimilarity(left, right);
  return sim.overlap >= TOPIC_SOURCE_MIN_OVERLAP && sim.jaccard >= TOPIC_SOURCE_JACCARD_MIN;
}

/* ------------------------------ 覆盖判定 ------------------------------ */

export type TopicCandidateKind = "page" | "proposal" | "draft";

/** 覆盖判定的输入候选：正式主题页 / 待签收提案 / 未转正草稿。 */
export interface TopicCandidate {
  id: string;
  title: string;
  kind: TopicCandidateKind;
  /** 有效来源（调用方用 `effectiveSources` 算好）。 */
  sources: readonly string[];
  /** 主题标签（只作辅助信号展示，不参与结论）。 */
  tags?: readonly string[];
}

export type ClusterAction = "covered" | "merge" | "pending" | "new";

export interface ClusterPlan {
  action: ClusterAction;
  /** 命中的候选；`new` 时为 null。 */
  target: TopicCandidate | null;
  jaccard: number;
  containment: number;
  overlap: number;
  /** 簇里尚未被目标声明的文档（素材要逐条列出来）。 */
  missing: string[];
  /** 同标签但未命中的候选：只展示，不改变结论。 */
  sameTag: TopicCandidate[];
}

function normalizedTag(raw: string | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

interface CandidateMatch {
  candidate: TopicCandidate;
  similarity: SourceSimilarity;
  containmentMatch: boolean;
  symmetricMatch: boolean;
}

function matchCandidate(
  clusterIds: readonly string[],
  candidate: TopicCandidate,
): CandidateMatch | null {
  const similarity = sourceSimilarity(clusterIds, candidate.sources);
  if (similarity.overlap < TOPIC_SOURCE_MIN_OVERLAP) return null;
  // 包含度匹配：簇内大部分文档已被该页声明，且该页没有大到「什么都能装」。
  const containmentMatch =
    similarity.containmentLeft >= TOPIC_CLUSTER_CONTAINMENT_MIN &&
    candidate.sources.length <= clusterIds.length * TOPIC_MEGA_PAGE_RATIO;
  // 对称重合：两边几乎同一批文档。
  const symmetricMatch = similarity.jaccard >= TOPIC_SOURCE_JACCARD_MIN;
  if (!containmentMatch && !symmetricMatch) return null;
  return { candidate, similarity, containmentMatch, symmetricMatch };
}

const KIND_RANK: Record<TopicCandidateKind, number> = { page: 0, proposal: 1, draft: 2 };

/**
 * 单个簇的覆盖结论（纯函数，verify 直测）。
 *
 * 命中优先级：正式页 > 待签收提案 > 草稿（已有页面能并入就别等提案）；
 * 同类内按 Jaccard → 包含度 → 交集 → id 排序，保证同输入同输出。
 */
export function planClusterAction(
  clusterDocIds: readonly string[],
  candidates: readonly TopicCandidate[],
  tag?: string,
): ClusterPlan {
  const matches: CandidateMatch[] = [];
  for (const candidate of candidates) {
    const match = matchCandidate(clusterDocIds, candidate);
    if (match) matches.push(match);
  }
  matches.sort(
    (a, b) =>
      KIND_RANK[a.candidate.kind] - KIND_RANK[b.candidate.kind] ||
      b.similarity.jaccard - a.similarity.jaccard ||
      b.similarity.containmentLeft - a.similarity.containmentLeft ||
      b.similarity.overlap - a.similarity.overlap ||
      a.candidate.id.localeCompare(b.candidate.id),
  );

  const best = matches[0] ?? null;
  const tagKey = normalizedTag(tag);
  const sameTag =
    tagKey === ""
      ? []
      : candidates.filter(
          (candidate) =>
            candidate.id !== best?.candidate.id &&
            (candidate.tags ?? []).some((item) => normalizedTag(item) === tagKey),
        );

  if (!best) {
    return {
      action: "new",
      target: null,
      jaccard: 0,
      containment: 0,
      overlap: 0,
      missing: [...clusterDocIds],
      sameTag,
    };
  }

  const declared = idSet(best.candidate.sources);
  const missing = clusterDocIds.filter((id) => !declared.has(id));
  const action: ClusterAction =
    best.candidate.kind === "page"
      ? missing.length === 0
        ? "covered"
        : "merge"
      : "pending";

  return {
    action,
    target: best.candidate,
    jaccard: best.similarity.jaccard,
    containment: best.similarity.containmentLeft,
    overlap: best.similarity.overlap,
    missing,
    sameTag,
  };
}

/* ------------------------------ 签收闸 ------------------------------ */

export interface DuplicateTopicTarget {
  docId: string;
  title: string;
  kind: TopicCandidateKind;
  jaccard: number;
  overlap: number;
  containment: number;
  /** 标题 Dice（来源判据命中时也给出，方便 UI 展示原因）。 */
  titleScore: number;
  matchedBy: "source" | "title";
}

/**
 * 新建主题页前的重复目标（纯函数）：只认**正式主题页**（草稿/提案不算冲突，
 * 它们还没落库，交给覆盖判定当 `pending` 处理）。
 *
 * 判据：来源 Jaccard ≥ 0.8 且交集 ≥ 2，或标题 Dice ≥ 0.75。
 * 命中多个时取来源重合最高的一个（同分取标题更像的）。
 */
export function findDuplicateTopicTarget(
  input: { title: string; sources: readonly string[] },
  candidates: readonly TopicCandidate[],
): DuplicateTopicTarget | null {
  let best: DuplicateTopicTarget | null = null;
  for (const candidate of candidates) {
    if (candidate.kind !== "page") continue;
    const similarity = sourceSimilarity(input.sources, candidate.sources);
    const titleScore = titleSimilarity(input.title, candidate.title);
    const bySource =
      similarity.overlap >= TOPIC_SOURCE_MIN_OVERLAP &&
      similarity.jaccard >= TOPIC_SOURCE_JACCARD_MIN;
    const byTitle = titleScore >= TITLE_DUPLICATE_THRESHOLD;
    if (!bySource && !byTitle) continue;
    const target: DuplicateTopicTarget = {
      docId: candidate.id,
      title: candidate.title,
      kind: candidate.kind,
      jaccard: similarity.jaccard,
      overlap: similarity.overlap,
      containment: similarity.containmentLeft,
      titleScore,
      matchedBy: bySource ? "source" : "title",
    };
    if (
      !best ||
      target.jaccard > best.jaccard ||
      (target.jaccard === best.jaccard && target.titleScore > best.titleScore) ||
      (target.jaccard === best.jaccard &&
        target.titleScore === best.titleScore &&
        target.docId.localeCompare(best.docId) < 0)
    ) {
      best = target;
    }
  }
  return best;
}
