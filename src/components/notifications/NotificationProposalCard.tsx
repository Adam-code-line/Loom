"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  FilePenLine,
  FilePlus2,
  FolderInput,
  Layers,
  Link2,
  ListTree,
  Loader2,
  Tags,
  Lightbulb,
} from "lucide-react";

import type { NotificationItem } from "@/lib/notifications/feed";

/**
 * 铃铛里的紧凑提案卡：一键接受 / 拒绝，不必跳任务台。
 *
 * 复用既有签收端点（/api/agent/proposals/[id]/accept|reject），与 /today 的
 * ProposalReview 同口径；签收后 invalidate notifications + router.refresh，
 * 两边缓存一起刷新。需要编辑正文（new_doc / edit_doc / merge）的走「详情」
 * 跳到 /today 全量审阅——简单提案在铃铛里快签，复杂的才去任务台。
 */

const KIND_ICON: Record<string, typeof Lightbulb> = {
  new_doc: FilePlus2,
  edit_doc: FilePenLine,
  merge: Layers,
  tag_suggestions: Tags,
  link_suggestions: Link2,
  move: FolderInput,
  wiki_structure: ListTree,
};

type ProposalItem = Extract<NotificationItem, { type: "proposal" }>;

export function NotificationProposalCard({ proposal }: { proposal: ProposalItem }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<null | "accept" | "reject">(null);

  const Icon = KIND_ICON[proposal.kind] ?? Lightbulb;

  async function act(action: "accept" | "reject") {
    setBusy(action);
    try {
      const res = await fetch(`/api/agent/proposals/${proposal.proposalId}/${action}`, {
        method: "POST",
        headers: action === "accept" ? { "content-type": "application/json" } : undefined,
        body: action === "accept" ? "{}" : undefined,
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; status?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (action === "accept") {
        toast.success(
          data.status === "stale" ? "提案已失效，可在任务台重跑" : `已接受：${proposal.kindLabel}`,
        );
      } else {
        toast.success("已拒绝");
      }
      await queryClient.invalidateQueries({ queryKey: ["notifications"] });
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败，请稍后重试");
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="rounded-xl border border-foreground/10 bg-card/60 px-3 py-2.5">
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="text-2xs uppercase tracking-wider text-muted-foreground">
              {proposal.kindLabel}
            </span>
            <span className="text-3xs text-muted-foreground/70">{proposal.timeLabel}</span>
          </div>
          <p className="mt-0.5 truncate text-xs font-medium text-foreground">{proposal.title}</p>
          {proposal.detail ? (
            <p className="mt-0.5 line-clamp-2 text-3xs leading-relaxed text-muted-foreground">
              {proposal.detail}
            </p>
          ) : null}
        </div>
      </div>

      <div className="mt-2 flex items-center gap-1.5">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void act("accept")}
          className="inline-flex items-center justify-center gap-1 rounded-lg bg-foreground px-2.5 py-1 text-2xs font-medium text-background transition hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
        >
          {busy === "accept" ? <Loader2 className="size-3 animate-spin" /> : null}
          接受
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void act("reject")}
          className="rounded-lg border border-foreground/12 px-2.5 py-1 text-2xs text-muted-foreground transition hover:border-destructive/40 hover:text-destructive disabled:cursor-wait disabled:opacity-60"
        >
          {busy === "reject" ? <Loader2 className="size-3 animate-spin" /> : null}
          拒绝
        </button>
        <button
          type="button"
          onClick={() => router.push("/today?view=all#review")}
          className="ml-auto text-3xs text-muted-foreground transition hover:text-foreground"
        >
          详情 →
        </button>
      </div>
    </li>
  );
}
