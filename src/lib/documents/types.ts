/**
 * 文档（Document）—— 一份可以继续写的稿子。
 *
 * 关键约定（见 docs/03-文档系统与协作/文档系统方案.md §4.1）：
 *   - `content` 是**唯一事实来源**：markdown 原文，块就是正文里的 ```fence```。
 *   - `blocks` 不进这个接口：它是服务端派生索引，客户端永远重新解析 content。
 *   - 没有 themeId：文档不带主题（决策 #4），阅读态统一用应用主题。
 *
 * 与消息同构的好处：`parseBlocks(content)` 直接就能渲染，
 * 导出 md 就是 content 本身，diff 就是文本 diff。
 */

/**
 * 文档语义字段（docs/03-文档系统与协作/上下文系统设计.md §3.2，P0）。
 *
 * 三个 AI 建议字段 + 各自的"人工接管"标记 + 生成时的 content 哈希。
 * hash 与当前 content 不一致 = AI 建议已过期（生成被跳过或内容后来又变了），
 * 但旧值照常展示 / 照常进检索——语义字段空着不比报错更糟。
 */
/**
 * 语义生成状态（落库列 semanticsStatus，生成是后台异步流程）：
 *   ""       不适用（草稿 / 尚未排程）
 *   queued   已排队（防抖窗口内或正在等待执行）
 *   running  生成中（模型调用进行时）
 *   ok       完成（含"哈希未变视为完成"——语义字段已在）
 *   failed   失败（无可用模型 / 输出解析失败 / 调用异常）
 */
export type SemanticsStatus = "" | "queued" | "running" | "ok" | "failed";

export interface DocSemantics {
  summary: string;
  aiTags: string[];
  docKind: string;
  summaryManual: boolean;
  aiTagsManual: boolean;
  docKindManual: boolean;
  hash: string;
  /** 生成状态：面板据此显示"正在生成 / 失败可重试 / 完成"。 */
  status: SemanticsStatus;
}

export interface Doc {
  id: string;
  title: string;
  /** markdown 原文。 */
  content: string;
  /** 草稿区：同一会话最多一份，不进 /docs 主列表。 */
  inbox: boolean;
  pinned: boolean;
  tags: string[];
  folderId?: string;
  /** 溯源：来自哪个会话（定稿后只读展示，删会话不影响文档）。 */
  sourceConversationId?: string;
  /** 已经收进来的消息 id（重复「存为文档」据此去重）。 */
  sourceMessageIds: string[];
  /**
   * 整理引用的源文档 id（wiki_upsert 落点写、并入取并集；P2 体检据此查引用失效）。
   * 只有整理产物有这个字段——人工建的文档不设（undefined = 没有引用记录）。
   */
  sourceDocIds?: string[];
  /** 外部来源 provenance（剪藏/RSS）：自有文档不设。externalId 是幂等去重键。 */
  sourceType?: string;
  sourceUrl?: string;
  externalId?: string;
  fetchedAt?: number;
  /** AI 语义建议（summary / aiTags / docKind）。 */
  semantics?: DocSemantics;
  createdAt: number;
  updatedAt: number;
  publishedAt?: number;
  shareId?: string;
}

/**
 * 列表用的轻量形态：**不带 content**。
 *
 * 文档正文可能几 KB 到几十 KB，列表只要摘要；把正文一起下发会让
 * `/docs` 的首屏载荷随文档数线性膨胀。搜索（P0 的服务端 contains）也不需要它。
 */
export interface DocSummary {
  id: string;
  title: string;
  inbox: boolean;
  pinned: boolean;
  tags: string[];
  folderId?: string;
  /** 文档类型（"" = 未分类）：列表按类型分组用。 */
  docKind: string;
  sourceConversationId?: string;
  /** 外部来源徽标用（剪藏/RSS）；自有文档为 undefined。 */
  sourceType?: string;
  sourceUrl?: string;
  createdAt: number;
  updatedAt: number;
  /** 正文摘要（`markdownToPlainText` 的结果）。 */
  excerpt: string;
  /** 块数量，用来在列表上给出"这一份有多少内容"的量感。 */
  blockCount: number;
}

export function createDoc(partial?: Partial<Doc>): Doc {
  const now = Date.now();
  return {
    id: partial?.id ?? `doc_${Math.random().toString(36).slice(2, 10)}`,
    title: partial?.title ?? "未命名文档",
    content: partial?.content ?? "",
    inbox: partial?.inbox ?? false,
    pinned: partial?.pinned ?? false,
    tags: partial?.tags ?? [],
    folderId: partial?.folderId,
    sourceConversationId: partial?.sourceConversationId,
    sourceMessageIds: partial?.sourceMessageIds ?? [],
    sourceDocIds: partial?.sourceDocIds ?? [],
    sourceType: partial?.sourceType,
    sourceUrl: partial?.sourceUrl,
    externalId: partial?.externalId,
    fetchedAt: partial?.fetchedAt,
    createdAt: partial?.createdAt ?? now,
    updatedAt: partial?.updatedAt ?? now,
  };
}
