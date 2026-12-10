/**
 * 阅读左栏「知识树」派生（docs/知识区阅读导航统一方案）。
 *
 * 口径：
 *   - 最上层 = 空间/分类（复用 `TopicCard.categoryKey`，与 Wiki 首页同源）；
 *   - 中层 = 已发布主题页；
 *   - 下层 = 主题 `sourceDocIds` 指向的正式文档（只认强归属）。
 *
 * 一篇文档被多个主题引用时，只在一个「主归属」主题下展开：
 * 与文档标签交集最多 → 置顶 → 主题更新时间 → id，保证结果稳定；
 * 其余主题放进该文档节点的 `alsoIn`，UI 显示「也属于」。
 *
 * 纯函数、无 IO：页面 RSC 负责取数，测试直接喂普通对象。
 */

import {
  documentTopicTags,
  type TopicCard,
  type TopicCategory,
} from "@/lib/wiki/topics";

export interface ReaderTreeDocInput {
  id: string;
  title: string;
  tags: string | readonly string[];
  aiTags: string | readonly string[];
  updatedAt: number;
}

export interface ReaderTopicRef {
  id: string;
  title: string;
}

export interface ReaderTreeDocNode {
  kind: "doc";
  id: string;
  title: string;
  updatedAt: number;
  /** 同一篇文档被其他主题引用时，显示「也属于」。 */
  alsoIn: ReaderTopicRef[];
}

export interface ReaderTreeTopicNode {
  kind: "topic";
  id: string;
  title: string;
  updatedAt: number;
  pinned: boolean;
  /** 主题声明的有效来源总数（只在主归属主题下展开）。 */
  sourceCount: number;
  children: ReaderTreeDocNode[];
  /** 归属其他主题、因此不在本主题下展开的来源数。 */
  elsewhereCount: number;
}

export interface ReaderTreeSpaceNode {
  kind: "space";
  key: string;
  title: string;
  /** 分类门户 /docs/wiki/c/<key>。 */
  href: string;
  topicCount: number;
  children: ReaderTreeTopicNode[];
}

export interface ReaderTreeNeighbor {
  id: string;
  title: string;
  updatedAt: number;
  kind: "topic" | "doc";
}

export interface ReaderTree {
  spaces: ReaderTreeSpaceNode[];
  topicCount: number;
  /** 根 → 当前节点的 key 链，供 UI 自动展开。 */
  currentPath: string[];
  currentSpaceKey?: string;
  currentSpaceName?: string;
  currentTopicId?: string;
  currentTopicTitle?: string;
  /** 当前文档（普通文档）所属的其他主题。 */
  alsoIn: ReaderTopicRef[];
  /** 当前普通文档没有归入任何主题；索引页 / 主题页不会标记为未归档。 */
  unfiled: boolean;
  /** 同一主题内的上一篇 / 下一篇（主题页则在同分类主题之间）。 */
  prev?: ReaderTreeNeighbor;
  next?: ReaderTreeNeighbor;
}

export interface BuildReaderTreeInput {
  topics: TopicCard[];
  categories: TopicCategory[];
  /** 文档池：只应包含正式普通文档（不含主题页 / 索引页 / 草稿）。 */
  docs: ReaderTreeDocInput[];
  currentDocId: string;
  /** 当前文档 docKind；用于区分索引页与普通文档的未归档语义。 */
  currentDocKind?: string;
}

function topicSort(a: TopicCard, b: TopicCard): number {
  return (
    Number(b.pinned) - Number(a.pinned) ||
    b.updatedAt - a.updatedAt ||
    a.title.localeCompare(b.title, "zh")
  );
}

function docSort(a: ReaderTreeDocNode, b: ReaderTreeDocNode): number {
  return b.updatedAt - a.updatedAt || a.title.localeCompare(b.title, "zh");
}

/** 与文档标签交集数：用于多主题时选主归属。 */
function tagOverlap(topic: TopicCard, doc: ReaderTreeDocInput | undefined): number {
  if (!doc) return 0;
  const tags = new Set(documentTopicTags(doc));
  let hits = 0;
  for (const tag of topic.tags) if (tags.has(tag)) hits += 1;
  return hits;
}

/** 多主题归属时选主主题；规则固定，保证每次渲染一致。 */
export function pickPrimaryTopic(
  candidates: TopicCard[],
  doc?: ReaderTreeDocInput,
): TopicCard | null {
  if (candidates.length === 0) return null;
  return [...candidates].sort(
    (a, b) =>
      tagOverlap(b, doc) - tagOverlap(a, doc) ||
      Number(b.pinned) - Number(a.pinned) ||
      b.updatedAt - a.updatedAt ||
      a.id.localeCompare(b.id),
  )[0];
}

function neighborOfDoc(node: ReaderTreeDocNode): ReaderTreeNeighbor {
  return { id: node.id, title: node.title, updatedAt: node.updatedAt, kind: "doc" };
}

function neighborOfTopic(node: ReaderTreeTopicNode): ReaderTreeNeighbor {
  return { id: node.id, title: node.title, updatedAt: node.updatedAt, kind: "topic" };
}

/** 在一组文档节点里取当前文档的上一篇 / 下一篇。 */
function withDocNeighbors(
  children: ReaderTreeDocNode[],
  currentId: string,
): Pick<ReaderTree, "prev" | "next"> {
  const index = children.findIndex((item) => item.id === currentId);
  if (index < 0) return {};
  return {
    prev: index > 0 ? neighborOfDoc(children[index - 1]) : undefined,
    next: index < children.length - 1 ? neighborOfDoc(children[index + 1]) : undefined,
  };
}

/**
 * 建树。所有节点都由真实主题与文档派生；没有主题时返回空 `spaces`，
 * 由 UI 回退到目录列表或空状态，不造占位节点。
 */
export function buildReaderTree(input: BuildReaderTreeInput): ReaderTree {
  const { topics, categories, docs, currentDocId, currentDocKind } = input;
  const docById = new Map(docs.map((doc) => [doc.id, doc]));
  const topicById = new Map(topics.map((topic) => [topic.id, topic]));

  // ── 归属：docId → 引用它的主题 ──
  const placements = new Map<string, string[]>();
  for (const topic of topics) {
    for (const docId of topic.sourceDocIds) {
      if (!docById.has(docId)) continue;
      const list = placements.get(docId) ?? [];
      if (!list.includes(topic.id)) list.push(topic.id);
      placements.set(docId, list);
    }
  }

  const primaryByDoc = new Map<string, string>();
  for (const [docId, topicIds] of placements) {
    const primary = pickPrimaryTopic(
      topicIds.map((id) => topicById.get(id)).filter((topic): topic is TopicCard => Boolean(topic)),
      docById.get(docId),
    );
    if (primary) primaryByDoc.set(docId, primary.id);
  }

  // ── 主题节点：只展开主归属文档 ──
  const topicNodes = new Map<string, ReaderTreeTopicNode>();
  for (const topic of topics) {
    const validSourceIds = [...new Set(topic.sourceDocIds)].filter((id) => docById.has(id));
    const children: ReaderTreeDocNode[] = [];
    for (const docId of validSourceIds) {
      if (primaryByDoc.get(docId) !== topic.id) continue;
      const doc = docById.get(docId);
      if (!doc) continue;
      const alsoIn = (placements.get(docId) ?? [])
        .filter((id) => id !== topic.id)
        .flatMap((id) => {
          const other = topicById.get(id);
          return other ? [{ id: other.id, title: other.title }] : [];
        });
      children.push({
        kind: "doc",
        id: doc.id,
        title: doc.title,
        updatedAt: doc.updatedAt,
        alsoIn,
      });
    }
    children.sort(docSort);
    topicNodes.set(topic.id, {
      kind: "topic",
      id: topic.id,
      title: topic.title,
      updatedAt: topic.updatedAt,
      pinned: topic.pinned,
      sourceCount: validSourceIds.length,
      children,
      elsewhereCount: validSourceIds.length - children.length,
    });
  }

  // ── 空间节点：分类顺序沿用 Wiki 首页（主题数降序、未分类最后）──
  const spaceNodes: ReaderTreeSpaceNode[] = [];
  for (const category of categories) {
    const children = category.topicIds
      .map((id) => topicNodes.get(id))
      .filter((node): node is ReaderTreeTopicNode => Boolean(node))
      .sort((a, b) => {
        const topicA = topicById.get(a.id);
        const topicB = topicById.get(b.id);
        return topicA && topicB ? topicSort(topicA, topicB) : 0;
      });
    if (children.length === 0) continue;
    spaceNodes.push({
      kind: "space",
      key: category.key,
      title: category.name,
      href: `/docs/wiki/c/${encodeURIComponent(category.key)}`,
      topicCount: children.length,
      children,
    });
  }

  const currentTopic = topicById.get(currentDocId);
  const currentSpace = currentTopic
    ? spaceNodes.find((space) => space.key === currentTopic.categoryKey)
    : undefined;

  // ── 当前文档定位 ──
  if (currentTopic && currentSpace) {
    const siblings = currentSpace.children;
    const index = siblings.findIndex((item) => item.id === currentTopic.id);
    return {
      spaces: spaceNodes,
      topicCount: topics.length,
      currentPath: [currentSpace.key, currentTopic.id],
      currentSpaceKey: currentSpace.key,
      currentSpaceName: currentSpace.title,
      currentTopicId: currentTopic.id,
      currentTopicTitle: currentTopic.title,
      alsoIn: [],
      unfiled: false,
      prev: index > 0 ? neighborOfTopic(siblings[index - 1]) : undefined,
      next:
        index >= 0 && index < siblings.length - 1
          ? neighborOfTopic(siblings[index + 1])
          : undefined,
    };
  }

  const primaryId = primaryByDoc.get(currentDocId);
  const primary = primaryId ? topicById.get(primaryId) : undefined;
  const primarySpace = primary
    ? spaceNodes.find((space) => space.key === primary.categoryKey)
    : undefined;
  if (primary && primarySpace) {
    const node = topicNodes.get(primary.id);
    const siblings = node?.children ?? [];
    const alsoIn = (placements.get(currentDocId) ?? [])
      .filter((id) => id !== primary.id)
      .flatMap((id) => {
        const other = topicById.get(id);
        return other ? [{ id: other.id, title: other.title }] : [];
      });
    return {
      spaces: spaceNodes,
      topicCount: topics.length,
      currentPath: [primarySpace.key, primary.id, currentDocId],
      currentSpaceKey: primarySpace.key,
      currentSpaceName: primarySpace.title,
      currentTopicId: primary.id,
      currentTopicTitle: primary.title,
      alsoIn,
      unfiled: false,
      ...withDocNeighbors(siblings, currentDocId),
    };
  }

  // 主题页 / 索引页不标未归档；普通文档才提示未归入主题。
  const unfiled = currentDocKind !== "index" && currentDocKind !== "synthesis";
  return {
    spaces: spaceNodes,
    topicCount: topics.length,
    currentPath: [],
    alsoIn: [],
    unfiled,
  };
}
