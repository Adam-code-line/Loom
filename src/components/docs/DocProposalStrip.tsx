"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Sparkles } from "lucide-react";

import { PROPOSAL_KIND_LABELS, type ProposalKind } from "@/lib/agent/types";

/**
 * 文档页的「待签收提案」条（docs/Agent编排方案.md §M6.3）。
 *
 * 任务台是签收的兜底入口；但修提案的目标文档就在这里——在文档页就地
 * 看见"AI 想改这篇哪里"比跳去任务台更符合"关联由产品建立"。
 * 预览保持克制：这里只给类型与理由（diff / 全文预览在任务台），
 * 防止在阅读页堆出一屏审阅信息。
 */

export type DocProposalItem = {
  id: string;
  kind: string;
  rationale: string;
};

export function DocProposalStrip({ proposals }: { proposals: DocProposalItem[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function act(id: string, action: "accept" | "reject") {
    setBusy(id);
    setNotice(null);
    try {
      const res = await fetch(`/api/agent/proposals/${id}/${action}`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string; status?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (action === "accept" && data.status === "stale") {
        setNotice("该提案已标记为失效：文档在提案生成后改动过（或目标不可用）。去任务台重跑任务即可。");
      }
      router.refresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "操作失败，请稍后重试");
    } finally {
      setBusy(null);
    }
  }

  if (proposals.length === 0) return null;

  return (
    <section className="mt-6 rounded-xl border border-foreground/10 bg-card px-4 py-3">
      <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
        <Sparkles className="size-3.5 text-brand" />
        AI 有 {proposals.length} 条提案待签收（签收前不影响本文档）
      </p>
      <ul className="mt-2 space-y-1.5">
        {proposals.map((proposal) => (
          <li key={proposal.id} className="flex items-center gap-2">
            <span className="shrink-0 rounded border border-foreground/12 bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {PROPOSAL_KIND_LABELS[proposal.kind as ProposalKind] ?? proposal.kind}
            </span>
            <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
              {proposal.rationale || "（无说明）"}
            </span>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void act(proposal.id, "accept")}
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-foreground px-2 py-0.5 text-[10px] font-medium text-background transition hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
            >
              {busy === proposal.id ? <Loader2 className="size-2.5 animate-spin" /> : null}
              接受
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void act(proposal.id, "reject")}
              className="shrink-0 rounded-md border border-foreground/12 px-2 py-0.5 text-[10px] text-muted-foreground transition hover:border-destructive/40 hover:text-destructive disabled:cursor-wait disabled:opacity-60"
            >
              拒绝
            </button>
          </li>
        ))}
      </ul>
      {notice ? (
        <p className="mt-2 rounded-lg border border-foreground/12 bg-muted/40 px-2.5 py-1.5 text-[11px] text-foreground">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
