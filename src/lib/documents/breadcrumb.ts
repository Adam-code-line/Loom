/**
 * 文档阅读页面包屑拼接（docs/04-知识区与Wiki/Wiki统一索引树方案.md §八）。
 *
 * 纯函数、零 IO：页面 RSC 把 `ReaderTree` 的当前路径投影 + 文档元信息喂进来，
 * 拿到 `KnowledgeCrumb[]` 直接交给 `KnowledgeChrome` 渲染。
 *
 * 层级规则（自上而下单调，禁止同级置换）：
 *   知识库 → [兜底容器] → [索引链] → [所属主题] → 当前文档
 *
 * 其中「兜底容器」只在没有索引链时出现，作为主题 / 文档的虚拟父级：
 *   - 索引页 → 「完整索引」；
 *   - 草稿 → 「草稿」；
 *   - 其余正式文档 → 「全部文档」。
 * 它必须排在主题之前，否则未归入索引的主题在「主题页 → 子文档」跳转时，
 * 会因为主题页不显示自身、子文档页又显示主题，出现「全部文档 / 主题」顺序置换。
 */
export interface DocBreadcrumbCrumb {
  label: string;
  href?: string;
}

export interface DocBreadcrumbInput {
  /** 当前路径上的索引链（不含当前文档自身），来自 ReaderTree.currentIndexTrail。 */
  indexTrail: ReadonlyArray<{ id: string; title: string }>;
  /** 当前文档所属主题（主题页自身传入后会被排除，不重复显示）。 */
  topic?: { id: string; title: string } | null;
  currentDocId: string;
  currentDocTitle: string;
  isIndex: boolean;
  inbox: boolean;
}

export function buildDocBreadcrumb(input: DocBreadcrumbInput): DocBreadcrumbCrumb[] {
  const { indexTrail, topic, currentDocId, currentDocTitle, isIndex, inbox } = input;
  const hasIndexTrail = indexTrail.length > 0;

  // 主题页访问自身时不重复显示自己：与 currentIndexTrail 不含自身同理。
  const topicCrumb =
    topic && topic.id !== currentDocId
      ? { label: topic.title, href: `/docs/${topic.id}` }
      : undefined;

  return [
    { label: "知识库", href: "/docs/wiki" },
    // 兜底容器是虚拟父级，必须在索引链 / 主题之前。
    ...(hasIndexTrail
      ? []
      : [
          isIndex
            ? { label: "完整索引", href: "/docs/wiki" }
            : {
                label: inbox ? "草稿" : "全部文档",
                href: inbox ? undefined : "/docs/all",
              },
        ]),
    ...indexTrail.map((index) => ({ label: index.title, href: `/docs/${index.id}` })),
    ...(topicCrumb ? [topicCrumb] : []),
    { label: currentDocTitle },
  ];
}
