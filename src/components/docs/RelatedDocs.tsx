"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { GitBranch } from "lucide-react";

import type { DocSummary } from "@/lib/documents/types";
import { isCompiledDocKind, isIndexDoc } from "@/lib/documents/taxonomy";

/** 相关条目：DocSummary 之外带 docKind（编译知识置顶/徽标用）与相似度。 */
type RelatedDoc = DocSummary & { docKind?: string; score?: number };

/**
 * 相关文档侧栏（docs/03-文档系统与协作/上下文系统设计.md §4.5）。
 *
 * 挂在文档阅读页：语义相近的文档（标题+summary 代表向量近邻）。
 * 查询时现算（服务端），本组件只负责拉取与展示——失败/为空都静默收起，
 * 不打扰阅读（导航是"浏览"动作，没有结果就是没有，不是错误）。
 *
 * 编译知识（主题页/索引页，智库实施方案 任务 0.3）置顶并加徽标：
 * 关联要被看见（理念三），已整理的页优先于原始文档。
 */
export function RelatedDocs({ id }: { id: string }) {
  const [related, setRelated] = useState<RelatedDoc[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/documents/${id}/related`);
        if (!res.ok) return;
        const data = (await res.json()) as { related?: RelatedDoc[] };
        if (!cancelled && data.related && data.related.length > 0) setRelated(data.related);
      } catch {
        // 静默：相关文档空着不比报错更糟。
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (!related || related.length === 0) return null;

  return (
    <aside className="rounded-2xl border border-foreground/10 bg-card p-4">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <GitBranch className="size-3.5" />
        相关文档
      </div>
      <ul className="mt-3 grid gap-2 sm:grid-cols-3">
        {related.slice(0, 3).map((doc) => (
          <li key={doc.id} className="min-w-0">
            <Link
              href={`/docs/${doc.id}`}
              className="group flex h-full min-h-24 flex-col rounded-lg border border-foreground/[0.08] px-2.5 py-2 transition hover:border-brand/30 hover:bg-secondary/40"
            >
              <div className="flex flex-wrap items-center gap-1">
                {isCompiledDocKind(doc.docKind) ? (
                  <span className="shrink-0 rounded border border-brand/40 bg-brand/10 px-1 py-px text-3xs text-brand">
                    {isIndexDoc({ docKind: doc.docKind }) ? "索引页" : "主题页"}
                  </span>
                ) : null}
                <span className="line-clamp-2 min-w-0 text-xs font-medium leading-snug text-foreground transition group-hover:text-brand">
                  {doc.title}
                </span>
              </div>
              <span className="mt-1 line-clamp-2 text-3xs leading-relaxed text-muted-foreground">
                {doc.excerpt || "（空白文档）"}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </aside>
  );
}
