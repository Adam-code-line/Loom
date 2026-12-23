/**
 * 主题聚类（docs/05-对话与Agent/Agent编排方案.md §13-A4）：把文档按标签（人工 ∪ AI）分簇，
 * 同标签 ≥ 3 篇才算候选主题。纯函数，不碰 IO——runner 负责查库喂数据，
 * verify 直测这里。
 *
 * 归属：标签聚类与覆盖判定是 Wiki / 文档领域能力（`lib/wiki/topics.ts` 与
 * Agent 的 `wiki_compile` 共用），所以放在 `lib/wiki`，由 Agent 单向依赖，
 * 不再反向 import Agent。
 *
 * 口径（实施时自决，方案只写了"聚类 → 大纲 → 分节"）：
 *   - 标签归一 trim + 小写（与 mergeTags 同口径），空标签丢弃；
 *   - 一篇文档可进多个簇（挂多标签是常态，不选边）；
 *   - 簇按文档数降序、同数按标签字典序（稳定输出，材料可复现）；
 *   - 每簇素材最多 10 篇（按最近更新），避免单簇撑爆提示词。
 */

export interface ClusterDoc {
  id: string;
  title: string;
  /** 已解析的标签（人工 ∪ AI，归一前的原样即可）。 */
  tags: string[];
  /** 摘要（材料展示用，可空）。 */
  summary?: string;
  /** 最近更新时间毫秒（簇内排序用；缺省排最后）。 */
  updatedAt?: number;
}

export interface TagCluster {
  tag: string;
  docs: ClusterDoc[];
}

export const MIN_CLUSTER_DOCS = 3;
export const MAX_CLUSTERS = 8;
export const MAX_DOCS_PER_CLUSTER = 10;

/** 聚类标签归一（trim + 小写）：聚簇、覆盖判定与草稿覆盖比较共用这一份。 */
export function normalizeClusterTag(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * 供给侧建议信号（A4 补，2026-12-03）：哪些簇**还没有主题页覆盖**。
 * 覆盖判定按标签相等（归一后比较）——wiki_compile 产出的主题页固定带簇标签
 * （prompt 要求 tags 用簇标签加「主题页」），这里与产出口径对齐；不看标题
 * 包含，避免「ai」这类短标签把所有主题页都误判成"已覆盖"。
 */
export function uncoveredClusters(
  docs: readonly ClusterDoc[],
  synthesisTags: readonly string[],
): TagCluster[] {
  const covered = new Set(synthesisTags.map(normalizeClusterTag).filter(Boolean));
  return clusterByTags(docs).filter((cluster) => !covered.has(cluster.tag));
}

/** 按标签聚簇：≥ minDocs 篇成簇，降序取前 maxClusters 个。 */
export function clusterByTags(
  docs: readonly ClusterDoc[],
  minDocs: number = MIN_CLUSTER_DOCS,
  maxClusters: number = MAX_CLUSTERS,
  maxDocsPerCluster: number = MAX_DOCS_PER_CLUSTER,
): TagCluster[] {
  const byTag = new Map<string, ClusterDoc[]>();
  const seenPerTag = new Map<string, Set<string>>();
  for (const doc of docs) {
    // 同一文档的重复标签只算一次（避免 doc_tags_dup 把自己刷成两票）。
    const docTags = new Set(
      doc.tags.map(normalizeClusterTag).filter((tag) => tag.length > 0),
    );
    for (const tag of docTags) {
      const bucket = byTag.get(tag) ?? [];
      const seen = seenPerTag.get(tag) ?? new Set<string>();
      if (!seen.has(doc.id)) {
        seen.add(doc.id);
        bucket.push(doc);
      }
      byTag.set(tag, bucket);
      seenPerTag.set(tag, seen);
    }
  }

  return [...byTag.entries()]
    .filter(([, bucket]) => bucket.length >= minDocs)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], "zh"))
    .slice(0, maxClusters)
    .map(([tag, bucket]) => ({
      tag,
      docs: [...bucket]
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        .slice(0, maxDocsPerCluster),
    }));
}
