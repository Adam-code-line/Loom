"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { History, X } from "lucide-react";

import { formatRelativeTime } from "@/lib/format";
import {
  describeWikiUpdateCounts,
  type WikiSinceLastVisit,
} from "@/lib/wiki/updates-pure";
import { cn } from "@/lib/utils";

/** 本次页面加载的展示标记：挂在 window 上，完整刷新后自然清空，站内导航不重置。 */
const SHOWN_FLAG = "__loomWikiSinceLastVisitShown";
const ENTER_MS = 20;
const EXIT_MS = 180;
const UPDATES_VISIBLE_MS = 6000;
const BRIEF_VISIBLE_MS = 3200;

type ToastWindow = Window & { [SHOWN_FLAG]?: boolean };
type Phase = "hidden" | "entering" | "open" | "closing";

/**
 * 知识库首页「全部」的「自你上次来」顶部居中一次性弹层
 * （docs/04-知识区与Wiki/索引即分区方案.md、docs/00-总览与理念/第二大脑能力补全方案.md F1）。
 *
 * 服务端用**旧游标**算好 summary 传入；客户端挂载后再决定是否展示（SSR 不输出）：
 *   - 每次完整刷新只弹一次（window 标记随页面重载清空；同一次 JS 会话站内切走再回来不重复弹）；
 *   - 有更新：三层计数（`describeWikiUpdateCounts`，截断带「至少」）+ 最近时间 +「查看全部更新 →」
 *     → `/docs/wiki/updates`；
 *   - 无更新：`没有新更新 · 上次来过 <相对时间>`；首次访问（无游标）：`已开始记录，下次来会告诉你变化`；
 *   - 挂载即 POST `/api/wiki/updates/seen` 推进游标（首次也静默建立），成功后刷新铃铛通知缓存；
 *     游标推进不受一次性展示标记影响（站内返回不重弹，但打开「全部」仍算已读）。
 * 与右上角铃铛（常驻、未读徽标）区分：这是顶部居中、几秒后自动收起、可手动关闭的瞬时提示。
 */
export function WikiSinceLastVisitToast({
  summary,
  lastSeenAt,
}: {
  summary: WikiSinceLastVisit | null;
  /** 进入本次页面前的旧游标；null = 首次访问（还没有 wikiSeenAt）。 */
  lastSeenAt: number | null;
}) {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<Phase>("hidden");
  const [paused, setPaused] = useState(false);

  // 推进游标：每次打开「全部」默认门户都执行（与弹层是否被一次性标记拦住无关）。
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

  // 每次完整页面加载只弹一次；window 标记在刷新后自然清空，站内导航不重置。
  useEffect(() => {
    const win = window as ToastWindow;
    if (win[SHOWN_FLAG]) return;
    win[SHOWN_FLAG] = true;
    setPhase("entering");
  }, []);

  // 先以进入态挂载一帧，再切到展开态触发过渡（避免初始即终态没有进场动画）。
  useEffect(() => {
    if (phase !== "entering") return;
    const timer = window.setTimeout(() => setPhase("open"), ENTER_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  const hasUpdates = (summary?.total ?? 0) > 0;
  const visibleMs = hasUpdates ? UPDATES_VISIBLE_MS : BRIEF_VISIBLE_MS;

  // 自动收起（悬停 / 聚焦时暂停）；收起动画播完再卸载。
  useEffect(() => {
    if (phase !== "open" || paused) return;
    const timer = window.setTimeout(() => setPhase("closing"), visibleMs);
    return () => window.clearTimeout(timer);
  }, [phase, paused, visibleMs]);

  useEffect(() => {
    if (phase !== "closing") return;
    const timer = window.setTimeout(() => setPhase("hidden"), EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  if (phase === "hidden") return null;

  const counts = hasUpdates && summary ? describeWikiUpdateCounts(summary.counts) : "";

  return (
    <div className="pointer-events-none fixed inset-x-0 top-16 z-40 flex justify-center px-4 print:hidden">
      <div
        role="status"
        aria-live="polite"
        aria-label="自你上次来"
        data-wiki-since-toast
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onFocus={() => setPaused(true)}
        onBlur={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          ) {
            setPaused(false);
          }
        }}
        className={cn(
          "pointer-events-auto flex w-full max-w-[440px] items-start gap-2.5 rounded-xl border border-brand/25 bg-card px-3 py-2.5 shadow-panel-lg",
          "transition duration-base ease-weave motion-reduce:transition-none",
          phase === "open" ? "translate-y-0 opacity-100" : "-translate-y-1.5 opacity-0",
        )}
      >
        <History className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-xs font-medium text-foreground">自你上次来</span>
            {hasUpdates ? (
              <>
                <span className="text-2xs text-muted-foreground">{counts}</span>
                {summary?.latestAt ? (
                  <span className="text-3xs text-muted-foreground">
                    最近 {formatRelativeTime(summary.latestAt)}
                  </span>
                ) : null}
              </>
            ) : lastSeenAt === null ? (
              <span className="text-2xs text-muted-foreground">
                已开始记录，下次来会告诉你变化
              </span>
            ) : (
              <span className="text-2xs text-muted-foreground">
                没有新更新 · 上次来过 {formatRelativeTime(lastSeenAt)}
              </span>
            )}
          </div>
          {hasUpdates ? (
            <Link
              href="/docs/wiki/updates"
              className="mt-0.5 inline-block text-2xs text-brand underline-offset-2 transition hover:underline"
            >
              查看全部更新 →
            </Link>
          ) : null}
        </div>
        <button
          type="button"
          aria-label="关闭提示"
          title="关闭"
          onClick={() => setPhase("closing")}
          className="-mr-1 -mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition hover:bg-secondary/60 hover:text-foreground"
        >
          <X className="size-3" aria-hidden />
        </button>
      </div>
    </div>
  );
}
