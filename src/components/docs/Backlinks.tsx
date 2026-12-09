import Link from "next/link";
import { Link2 } from "lucide-react";

import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { toDocSummary } from "@/lib/db-mappers";

/**
 * 反链区（智库实施方案 P3）：「哪些文档链到了这里」——显式双链的另一半。
 *
 * RSC 内联直查（与阅读页同一套可见性上下文），不做 client fetch：
 * 反链是页面级信息，多一刀 client 请求只增加一个切换点（理念③）。
 * 空列表静默收起（与 RelatedDocs 同口径）；草稿（inbox）不显示反链区。
 *
 * 数据源是 DocumentLink 派生表（写入点全量重算，见 lib/wiki/links-sync.ts），
 * 只取 resolved 行——ghost 链接（标题还没对应文档）没有"这里"可反链。
 */
export async function Backlinks({
  id,
  viewerId,
}: {
  id: string;
  viewerId: string;
}) {
  const vis = await loadVisibility(viewerId);

  // 两步查：先取出链到本文档的行，再用可见性谓词收口来源文档
  // （链接我的文档可能已被删/不再共享给我——那时这条反链对观看者不存在）。
  // 草稿不出站：反链只列正式文档（与 MCP read_doc 同一口径）。
  const links = await prisma.documentLink.findMany({
    where: { targetId: id },
    select: { sourceId: true },
    take: 100,
  });
  const sourceIds = links.map((l) => l.sourceId);
  if (sourceIds.length === 0) return null;

  const rows = await prisma.document.findMany({
    // 索引页会自动链到全部主题页：把它排除，否则每篇主题页的反链里都有一条
    // 「知识库索引」，纯噪音（P1-1）。
    where: { id: { in: sourceIds }, inbox: false, docKind: { not: "index" }, ...docVisibleWhere(vis) },
    orderBy: { updatedAt: "desc" },
    take: 50,
  });
  if (rows.length === 0) return null;

  return (
    <section aria-label="反向链接">
      <h2 className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <Link2 className="size-3.5" aria-hidden />
        链入此页 · {rows.length}
      </h2>
      <div className="flex flex-col gap-1">
        {rows.map((row) => {
          const summary = toDocSummary(row);
          return (
            <Link
              key={summary.id}
              href={`/docs/${summary.id}`}
              className="group rounded-lg border border-foreground/8 bg-card px-3 py-2 transition hover:border-foreground/20"
            >
              <span className="block text-sm font-medium text-foreground">
                {summary.title}
              </span>
              {summary.excerpt ? (
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                  {summary.excerpt}
                </span>
              ) : null}
            </Link>
          );
        })}
      </div>
    </section>
  );
}
