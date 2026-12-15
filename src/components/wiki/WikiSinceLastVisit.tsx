"use client";

import { useEffect, type ReactNode } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { BookOpen, ChevronDown, History, LayoutGrid, PanelsTopLeft } from "lucide-react";

import { CompactUpdateRow } from "@/components/wiki/WikiUpdateParts";
import { formatRelativeTime } from "@/lib/format";
import { updatesHref } from "@/lib/wiki/navigation";
import type { WikiSinceLastVisit } from "@/lib/wiki/updates-pure";

const TOPIC_PREVIEW = 5;
const INDEX_PREVIEW = 3;

/**
 * 知识库首页「全部」顶部的「自你上次来」摘要带（F1 方案 §三·展示 2，拍板 #1/#2/#4）。
 *
 * 服务端用**旧游标**算好 summary 传入，本次访问仍可见；客户端挂载后调用
 * `/api/wiki/updates/seen` 推进游标（首次无游标时 summary 为 null，只静默建立游标），
 * 成功后刷新铃铛通知缓存，`knowledge` 聚合未读随之消失。
 * 三级渐进披露：索引级 → 主题页级（默认 5 条，其余折叠）→ 文档级（默认折叠）。
 */
export function WikiSinceLastVisitBand({
  summary,
}: {
  summary: WikiSinceLastVisit | null;
}) {
  const queryClient = useQueryClient();
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/wiki/updates/seen", {
          method: "POST",
          keepalive: true,
        });
        if (res.ok) {
          void queryClient.invalidateQueries({ queryKey: ["notifications"] });
        }
      } catch {
        /* 推进游标失败不打扰浏览；下次打开「全部」会再次推进 */
      }
    })();
  }, [queryClient]);

  if (!summary || summary.total === 0) return null;

  const { counts } = summary;
  const atLeast = counts.truncated ? "至少 " : "";

  return (
    <section
      id="since-last-visit"
      aria-label="自你上次来"
      className="scroll-mt-24 rounded-xl border border-brand/25 bg-brand/[0.04] px-3.5 py-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-baseline gap-2 text-sm font-semibold tracking-tight text-foreground">
          <History className="size-3.5 shrink-0 self-center text-brand" aria-hidden />
          自你上次来
          <span className="text-3xs font-normal text-muted-foreground">
            {atLeast}
            {summary.total} 项更新
            {summary.latestAt ? ` · 最近 ${formatRelativeTime(summary.latestAt)}` : ""}
          </span>
        </h2>
        <Link
          href={updatesHref()}
          className="shrink-0 text-2xs text-muted-foreground transition hover:text-foreground"
        >
          全部更新 →
        </Link>
      </div>

      {summary.index.length > 0 ? (
        <SummaryGroup
          icon={<BookOpen className="size-3 text-muted-foreground" aria-hidden />}
          label="索引变动"
          unit="项"
          entries={summary.index}
          total={counts.index}
          atLeast={atLeast}
          preview={INDEX_PREVIEW}
          moreHref={updatesHref({ level: "index" })}
        />
      ) : null}

      {summary.topics.length > 0 ? (
        <SummaryGroup
          icon={<PanelsTopLeft className="size-3 text-muted-foreground" aria-hidden />}
          label="主题页更新"
          unit="个"
          entries={summary.topics}
          total={counts.topic}
          atLeast={atLeast}
          preview={TOPIC_PREVIEW}
          moreHref={updatesHref({ level: "topic" })}
        />
      ) : null}

      {summary.docs.length > 0 ? (
        <details className="group mt-2 rounded-lg border border-foreground/10 bg-card/60">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-1.5 text-2xs text-muted-foreground">
            <LayoutGrid className="size-3 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate">
              文档更新 {atLeast}
              {counts.doc} 篇
              <span className="ml-1 text-3xs">（默认折叠）</span>
            </span>
            <ChevronDown
              className="size-3 shrink-0 transition group-open:rotate-180"
              aria-hidden
            />
          </summary>
          <ul className="space-y-0.5 border-t border-foreground/10 p-1.5">
            {summary.docs.map((entry) => (
              <li key={entry.id}>
                <CompactUpdateRow entry={entry} />
              </li>
            ))}
          </ul>
          {counts.doc > summary.docs.length ? (
            <Link
              href={updatesHref({ level: "doc" })}
              className="block border-t border-foreground/10 px-2.5 py-1.5 text-2xs text-muted-foreground transition hover:text-foreground"
            >
              查看全部文档更新 →
            </Link>
          ) : null}
        </details>
      ) : null}
    </section>
  );
}

function SummaryGroup({
  icon,
  label,
  unit,
  entries,
  total,
  atLeast,
  preview,
  moreHref,
}: {
  icon: ReactNode;
  label: string;
  unit: string;
  entries: WikiSinceLastVisit["index"];
  total: number;
  atLeast: string;
  preview: number;
  moreHref: string;
}) {
  const visible = entries.slice(0, preview);
  const rest = entries.slice(preview);
  const hasMoreBeyond = total > entries.length;

  return (
    <div className="mt-2">
      <h3 className="flex items-center gap-1 text-3xs font-medium text-muted-foreground">
        {icon}
        {label}
        <span className="tabular-nums">
          {atLeast}
          {total} {unit}
        </span>
      </h3>
      <ul className="mt-0.5 space-y-0.5">
        {visible.map((entry) => (
          <li key={entry.id}>
            <CompactUpdateRow entry={entry} />
          </li>
        ))}
      </ul>
      {rest.length > 0 ? (
        <details className="group mt-0.5">
          <summary className="cursor-pointer list-none text-3xs text-muted-foreground transition hover:text-foreground">
            展开其余 {rest.length} 条
          </summary>
          <ul className="mt-0.5 space-y-0.5 border-t border-foreground/10 pt-1">
            {rest.map((entry) => (
              <li key={entry.id}>
                <CompactUpdateRow entry={entry} />
              </li>
            ))}
          </ul>
          {hasMoreBeyond ? (
            <Link
              href={moreHref}
              className="mt-0.5 inline-block text-3xs text-muted-foreground transition hover:text-foreground"
            >
              查看更多 →
            </Link>
          ) : null}
        </details>
      ) : hasMoreBeyond ? (
        <Link
          href={moreHref}
          className="mt-0.5 inline-block text-3xs text-muted-foreground transition hover:text-foreground"
        >
          查看其余 {total - entries.length} 条 →
        </Link>
      ) : null}
    </div>
  );
}
