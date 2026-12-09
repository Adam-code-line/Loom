"use client";

import Link from "next/link";
import { CheckCircle2, Inbox } from "lucide-react";

import type { ChatStreamStatus } from "@/lib/chat/types";

/**
 * 整理卡（智库可感知方案 阶段三 E）：wiki_upsert 执行期/完成态的"仪式感"皮肤。
 *
 * 数据来自状态帧（`stage: "wiki_upsert" / "wiki_upsert_done"`），全部是
 * **真实落库结果**——outcome/docId/kept/dropped 由 upsert.ts 的 meta 附言
 * 透传，不造假。
 *
 * 红线妥协（诚实记录）：执行期的三步指示是**真实执行顺序**（归纳来源 →
 * 提炼去重 → 写入收件箱），但不画假百分比——upsert 的各阶段是单次 IO，
 * 无法实时回报进度，装进度条就是造假。完成态的统计（新增 N 段/跳过 N 段）
 * 是真实数字。动效纯 CSS，`prefers-reduced-motion` 降级为静态卡。
 */

/** 执行期的三步真实顺序（用于阶段指示，不是百分比进度）。 */
const STEPS = ["归纳来源", "提炼去重", "写入收件箱"] as const;

export function WikiIngestRunningCard({
  title,
  sources,
}: {
  title?: string;
  sources?: number;
}) {
  return (
    <div className="rounded-xl border border-foreground/10 bg-secondary/60 px-3.5 py-3">
      <div className="flex items-center gap-2 text-xs font-medium text-foreground">
        <Inbox className="size-3.5 shrink-0 text-brand" aria-hidden />
        <span>
          正在整理成主题页{title ? (
            <span className="font-semibold">「{title}」</span>
          ) : null}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
        {sources ? <span>归纳 {sources} 个来源</span> : null}
        {/* 阶段指示：真实顺序逐步亮起（300ms 缓动）；reduced-motion 静态全亮。 */}
        <span className="flex items-center gap-1.5" aria-hidden>
          {STEPS.map((step, i) => (
            <span key={step} className="inline-flex items-center gap-1.5">
              {i > 0 ? <span className="opacity-40">·</span> : null}
              <span
                className="wiki-ingest-step"
                style={{ animationDelay: `${i * 0.9}s` }}
              >
                {step}
              </span>
            </span>
          ))}
        </span>
        <span className="sr-only">
          {STEPS.join("、")}
        </span>
      </div>
      <style jsx>{`
        .wiki-ingest-step {
          animation: wiki-step 2.7s ease-in-out infinite;
        }
        @keyframes wiki-step {
          0%,
          28% {
            opacity: 1;
            color: var(--foreground);
          }
          36%,
          100% {
            opacity: 0.45;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .wiki-ingest-step {
            animation: none;
            opacity: 0.45;
          }
        }
      `}</style>
    </div>
  );
}

/** 完成态文案由真实 outcome 决定；noop（全部重复）也要诚实说"没写入"。 */
export function WikiIngestDoneCard({
  title,
  outcome,
  docId,
  kept,
  dropped,
}: {
  title?: string;
  outcome?: "created" | "merged" | "noop";
  docId?: string;
  kept?: number;
  dropped?: number;
}) {
  const label =
    outcome === "merged"
      ? "已并入主题页"
      : outcome === "noop"
        ? "内容已存在，未重复写入"
        : "已放入收件箱草稿";
  const href = outcome === "merged" && docId ? `/docs/${docId}` : "/docs/all";
  const linkText = outcome === "merged" ? "打开 →" : "去确认 →";
  const stats: string[] = [];
  if (kept) stats.push(`新增 ${kept} 段`);
  if (dropped) stats.push(`跳过 ${dropped} 段重复`);

  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-foreground/10 bg-secondary/50 px-3 py-2 text-xs text-muted-foreground">
      <CheckCircle2 className="size-3.5 shrink-0 text-foreground" aria-hidden />
      <span className="text-foreground">
        ✓ {label}
        {title ? <span className="font-medium">「{title}」</span> : null}
      </span>
      {stats.length > 0 ? <span>{stats.join(" · ")}</span> : null}
      {outcome !== "noop" ? (
        <Link
          href={href}
          className="ml-auto font-medium text-foreground underline-offset-2 hover:underline"
        >
          {linkText}
        </Link>
      ) : null}
    </div>
  );
}

/** 状态帧 → 整理卡（MessageBubble / ThinkingIndicator 共用的分发）。 */
export function WikiIngestCardFromStatus({
  status,
}: {
  status: ChatStreamStatus;
}) {
  if (status.stage === "wiki_upsert") {
    return <WikiIngestRunningCard title={status.title} sources={status.sources} />;
  }
  if (status.stage === "wiki_upsert_done") {
    return (
      <WikiIngestDoneCard
        title={status.title}
        outcome={status.outcome}
        docId={status.docId}
        kept={status.kept}
        dropped={status.dropped}
      />
    );
  }
  return null;
}
