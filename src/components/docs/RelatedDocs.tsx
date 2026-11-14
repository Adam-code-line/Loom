"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { GitBranch } from "lucide-react";

import type { DocSummary } from "@/lib/documents/types";

/**
 * 相关文档侧栏（docs/上下文系统设计.md §4.5）。
 *
 * 挂在文档阅读页：语义相近的文档（标题+summary 代表向量近邻）。
 * 查询时现算（服务端），本组件只负责拉取与展示——失败/为空都静默收起，
 * 不打扰阅读（导航是"浏览"动作，没有结果就是没有，不是错误）。
 */
export function RelatedDocs({ id }: { id: string }) {
  const [related, setRelated] = useState<DocSummary[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/documents/${id}/related`);
        if (!res.ok) return;
        const data = (await res.json()) as { related?: DocSummary[] };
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
      <ul className="mt-3 space-y-2.5">
        {related.map((doc) => (
          <li key={doc.id}>
            <Link href={`/docs/${doc.id}`} className="group block">
              <div className="truncate text-sm font-medium text-foreground transition group-hover:text-brand">
                {doc.title}
              </div>
              <div className="mt-0.5 truncate text-xs text-muted-foreground">
                {doc.excerpt || "（空白文档）"}
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </aside>
  );
}
