import type { ReactNode } from "react";
import Link from "next/link";
import { FileText } from "lucide-react";

import { formatRelativeTime } from "@/lib/format";
import type { DocSummary } from "@/lib/documents/types";

/**
 * 文档行列表：`/docs` 与 `/projects` 共用同一份行样式。
 *
 * 为什么不各自写一遍：两页的行里都有"标题 / 摘要 / 块数 / 更新时间 / 来源对话"
 * 这五样信息与三个跳转链接（文档、来源对话），复制一次就会各自漂移
 * （改标题截断、加标签、改 hover 都要改两处）。这里只负责"行"，
 * 分组标题与空状态留给调用方——`/docs` 要分草稿与文档两组，`/projects` 只要一段。
 *
 * 服务端组件（没有交互），但也能被客户端组件引用。
 */
export function DocList({
  docs,
  sourceTitles,
  showDraftBadge = false,
  actions,
  chunks,
}: {
  docs: DocSummary[];
  /** 来源会话标题（查不到就退化成"来源对话"）。 */
  sourceTitles: Map<string, string>;
  /** 是否显示"草稿"标记（`/projects` 里混着草稿，需要标出来；`/docs` 已按组分开）。 */
  showDraftBadge?: boolean;
  /**
   * 行尾动作（置顶 / 移动到…）。
   *
   * 用 render prop 而不是在这里内联：`/projects` 的行不该出现"移动到目录"
   * （那是整理动作，属于 /docs 的语境），而两个页面共用同一份行样式。
   */
  actions?: (doc: DocSummary) => ReactNode;
  /**
   * 混合检索的命中片段（docs/上下文系统设计.md §4.3）：docId → 片段。
   * 有片段时替换正文摘要行——"为什么搜到它"比"它大概是什么"更相关。
   */
  chunks?: Record<string, Array<{ text: string }>>;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-foreground/10 bg-card shadow-panel">
      <ul className="divide-y divide-foreground/[0.07]">
        {docs.map((doc) => (
          <li key={doc.id} className="group/row transition hover:bg-muted/40">
            <div className="flex items-center gap-3 px-4 py-3">
              <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-foreground/12 text-muted-foreground">
                <FileText className="size-3.5" />
              </span>

              <Link href={`/docs/${doc.id}`} className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-foreground">
                  {doc.title}
                  {doc.pinned ? (
                    <span className="ml-1.5 text-[10px] font-normal text-brand">置顶</span>
                  ) : null}
                  {showDraftBadge && doc.inbox ? (
                    <span className="ml-1.5 rounded border border-foreground/12 bg-muted/60 px-1 py-0.5 text-[10px] font-normal text-muted-foreground">
                      草稿
                    </span>
                  ) : null}
                  {doc.tags.slice(0, 3).map((tag) => (
                    <span key={tag} className="ml-1.5 text-[10px] font-normal text-muted-foreground">
                      #{tag}
                    </span>
                  ))}
                </div>
                <div className="mt-0.5 truncate text-xs text-muted-foreground">
                  {chunks?.[doc.id]?.[0]?.text?.trim() || doc.excerpt || "（空白文档）"}
                </div>
              </Link>

              {actions ? actions(doc) : null}

              <div className="hidden shrink-0 text-right text-[11px] text-muted-foreground sm:block">
                <div>{formatRelativeTime(doc.updatedAt)}</div>
                <div>
                  {doc.blockCount} 块
                  {doc.sourceConversationId ? (
                    <>
                      {" · "}
                      <Link
                        href={`/c/${doc.sourceConversationId}`}
                        className="hover:text-foreground"
                        title="回到来源对话（只读链接，内容已断开）"
                      >
                        {sourceTitles.get(doc.sourceConversationId) ?? "来源对话"}
                      </Link>
                    </>
                  ) : null}
                </div>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}


