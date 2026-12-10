import Link from "next/link";
import { Link2 } from "lucide-react";

import { loadBacklinks } from "@/lib/documents/backlinks";

/**
 * 反链区（智库实施方案 P3）：「哪些文档链到了这里」——显式双链的另一半。
 *
 * RSC 内联直查（与阅读页同一套可见性上下文），不做 client fetch：
 * 反链是页面级信息，多一刀 client 请求只增加一个切换点（理念③）。
 * 空列表静默收起（与 RelatedDocs 同口径）；草稿（inbox）不显示反链区。
 *
 * 取数口径集中在 `lib/documents/backlinks.ts`，阅读左栏的「关系」与这里共用。
 */
export async function Backlinks({
  id,
  viewerId,
}: {
  id: string;
  viewerId: string;
}) {
  const rows = await loadBacklinks(viewerId, id);
  if (rows.length === 0) return null;

  return (
    <section aria-label="反向链接">
      <h2 className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <Link2 className="size-3.5" aria-hidden />
        链入此页 · {rows.length}
      </h2>
      <div className="flex flex-col gap-1">
        {rows.map((row) => (
          <Link
            key={row.id}
            href={`/docs/${row.id}`}
            className="group rounded-lg border border-foreground/8 bg-card px-3 py-2 transition hover:border-foreground/20"
          >
            <span className="block text-sm font-medium text-foreground">{row.title}</span>
            {row.excerpt ? (
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                {row.excerpt}
              </span>
            ) : null}
          </Link>
        ))}
      </div>
    </section>
  );
}
