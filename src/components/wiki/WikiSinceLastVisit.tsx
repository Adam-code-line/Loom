"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { History } from "lucide-react";

import { formatRelativeTime } from "@/lib/format";
import {
  describeWikiUpdateCounts,
  type WikiSinceLastVisit,
} from "@/lib/wiki/updates-pure";

/**
 * 知识库首页「全部」的「自你上次来」摘要行（收进统一更新面板卡头）。
 *
 * 服务端用**旧游标**算好 summary 传入，本次访问仍可见；客户端挂载后调用
 * `/api/wiki/updates/seen` 推进游标（首次无游标时 summary 为 null，只静默建立游标），
 * 成功后刷新铃铛通知缓存，`knowledge` 聚合未读随之消失。
 * 新条目由统一更新面板按 summary 标「新」；有更新才渲染锚点 `#since-last-visit`。
 */
export function WikiSinceLastVisitTracker({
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

  const counts = describeWikiUpdateCounts(summary.counts);

  return (
    <div
      id="since-last-visit"
      aria-label="自你上次来"
      className="mx-4 mt-2.5 flex scroll-mt-24 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border border-brand/25 bg-brand/[0.04] px-2.5 py-1.5 text-2xs"
    >
      <History className="size-3.5 shrink-0 text-brand" aria-hidden />
      <span className="font-medium text-foreground">自你上次来</span>
      {counts ? <span className="text-muted-foreground">{counts}</span> : null}
      {summary.latestAt ? (
        <span className="text-3xs text-muted-foreground">
          · 最近 {formatRelativeTime(summary.latestAt)}
        </span>
      ) : null}
    </div>
  );
}
