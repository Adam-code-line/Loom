import type { ReactNode } from "react";
import Link from "next/link";
import { FileText, Folder } from "lucide-react";

import { formatRelativeTime } from "@/lib/format";
import type { DocSummary } from "@/lib/documents/types";

/**
 * 文档行列表（/docs 专用的一份行样式）。
 *
 * 行里固定五样信息：标题 / 摘要 / 块数 / 更新时间 / 来源对话，
 * 文档页的草稿区、正式文档区、「与我共享」区共用；分组标题与空状态留给调用方。
 *
 * 服务端组件（没有交互），但也能被客户端组件引用。
 */
export function DocList({
  docs,
  sourceTitles,
  actions,
  chunks,
  folderNames,
  unfiledIds,
}: {
  docs: DocSummary[];
  /** 来源会话标题（查不到就退化成"来源对话"）。 */
  sourceTitles: Map<string, string>;
  /**
   * 行尾动作（置顶 / 移动到…）。
   *
   * 用 render prop 而不是在这里内联：「与我共享」的行不该出现目录整理动作
   * （接收者不落库，见团队协作 §3.2），而各区块共用同一份行样式。
   */
  actions?: (doc: DocSummary) => ReactNode;
  /**
   * 混合检索的命中片段（docs/03-文档系统与协作/上下文系统设计.md §4.3）：docId → 片段。
   * 有片段时替换正文摘要行——"为什么搜到它"比"它大概是什么"更相关。
   */
  chunks?: Record<string, Array<{ text: string }>>;
  /** 目录 id → 名字：传了才在行上显示所在文件夹（全部文档视图用）。 */
  folderNames?: Map<string, string>;
  /** 知识轴未归档 id 集合（TopicIndex 派生）：命中才打「未归档」标记。 */
  unfiledIds?: Set<string>;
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
                    <span className="ml-1.5 text-3xs font-normal text-brand">置顶</span>
                  ) : null}
                  {unfiledIds?.has(doc.id) ? (
                    <span className="ml-1.5 text-3xs font-normal text-muted-foreground">未归档</span>
                  ) : null}
                  {doc.sourceType ? (
                    <span className="ml-1.5 text-3xs font-normal text-muted-foreground">
                      {doc.sourceType === "rss" ? "RSS" : "剪藏"}
                    </span>
                  ) : null}
                  {doc.tags.slice(0, 3).map((tag) => (
                    <span key={tag} className="ml-1.5 text-3xs font-normal text-muted-foreground">
                      #{tag}
                    </span>
                  ))}
                  {folderNames ? (
                    <span className="ml-1.5 inline-flex items-center gap-0.5 align-baseline text-3xs font-normal text-muted-foreground">
                      <Folder className="size-2.5 opacity-70" aria-hidden />
                      {doc.folderId ? folderNames.get(doc.folderId) : "无文件夹"}
                    </span>
                  ) : null}
                </div>
                <div className="mt-0.5 truncate text-xs text-muted-foreground">
                  {chunks?.[doc.id]?.[0]?.text?.trim() || doc.excerpt || "（空白文档）"}
                </div>
              </Link>

              {actions ? actions(doc) : null}

              <div className="hidden shrink-0 text-right text-2xs text-muted-foreground sm:block">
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


