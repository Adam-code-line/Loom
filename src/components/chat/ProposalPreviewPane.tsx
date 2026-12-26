"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, Check, Loader2, PencilLine, X } from "lucide-react";

import type { PendingProposalView } from "@/components/tasks/ProposalReview";
import { DocDiffView } from "@/components/docs/DocDiffView";
import { acceptProposal, rejectProposal } from "@/lib/agent/proposal-client";
import { REJECT_REASONS, REJECT_REASON_LABELS, type RejectReason } from "@/lib/agent/types";
import { DOC_PROPOSAL_KINDS, PROPOSAL_KIND_LABELS } from "@/lib/agent/proposal-defs";
import { Markdown } from "@/lib/chat/markdown";

/**
 * 右栏「产出 → 待签收」的提案预览面（签收前的那份文档）。
 *
 * 与任务卡的提案卡共用同一签收语义（`proposal-client` + 同一 accept/reject 接口）：
 *   - 正文按 markdown 渲染，读全文不用再跳文档页；
 *   - 「编辑后接受」就地改标题 / 正文再签收（与工作台同一条写路径）；
 *   - 签收 / 拒绝后由调用方刷新缓存并退回列表——转正后文档会出现在产出列表。
 *
 * 只承载"有正文的提案"（新建 / 合并 / 整篇改写）；标签、移动、索引结构类
 * 提案没有文档正文，仍在对话任务卡或工作台签收。
 */

export function isDocProposal(proposal: PendingProposalView): boolean {
  return (
    (DOC_PROPOSAL_KINDS as readonly string[]).includes(proposal.kind) &&
    Boolean(proposal.newDoc ?? proposal.merge ?? proposal.edit)
  );
}

export function ProposalPreviewPane({
  proposal,
  onBack,
  onDecided,
}: {
  proposal: PendingProposalView;
  onBack: () => void;
  /** 签收 / 拒绝成功后调用（调用方负责失效缓存并退回列表）。 */
  onDecided: (id: string) => void | Promise<void>;
}) {
  const router = useRouter();
  const initialTitle =
    proposal.newDoc?.title ??
    proposal.merge?.title ??
    proposal.edit?.title ??
    proposal.docTitle ??
    "";
  const initialContent =
    proposal.newDoc?.content ??
    proposal.merge?.content ??
    proposal.edit?.proposedContent ??
    "";

  const [editing, setEditing] = useState(false);
  // 整篇改写默认先看 diff（这次改了什么），需要通读再切「全文」；编辑态永远是全文。
  const hasDiff = Boolean(proposal.edit && proposal.edit.lines.length > 0);
  const [showDiff, setShowDiff] = useState(hasDiff);
  const [title, setTitle] = useState(initialTitle);
  const [content, setContent] = useState(initialContent);
  const [busy, setBusy] = useState<"accept" | "reject" | null>(null);
  const [showReject, setShowReject] = useState(false);

  const kindLabel = PROPOSAL_KIND_LABELS[proposal.kind as keyof typeof PROPOSAL_KIND_LABELS] ?? proposal.kind;

  async function act(action: "accept" | "reject", reason?: RejectReason) {
    setBusy(action);
    try {
      if (action === "accept") {
        const result = await acceptProposal(proposal.id, {
          ...(title !== initialTitle ? { title } : {}),
          ...(content !== initialContent ? { content } : {}),
        });
        if (result.status === "stale") {
          toast.info("提案已失效，可在任务详情里基于最新版重跑");
        } else {
          toast.success("提案已签收，文档已转正");
        }
      } else {
        await rejectProposal(proposal.id, reason);
        toast.success("提案已拒绝");
      }
      await onDecided(proposal.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败，请稍后重试");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 头部：返回 + 提案标题 + 待签收标记（与文档预览同高同节奏，不画重线） */}
      <div className="shrink-0 px-3 pb-2 pt-1">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onBack}
            title="返回产出列表"
            className="rounded-md p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
          >
            <span className="sr-only">返回产出列表</span>
            <ArrowLeft className="size-3.5" />
          </button>
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground" title={title}>
            {title || "未命名提案"}
          </span>
          <span className="shrink-0 rounded-full border border-warning/40 bg-warning/[0.08] px-1.5 py-0.5 text-3xs text-warning">
            待签收
          </span>
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 px-1 text-3xs text-muted-foreground">
          <span className="rounded-full bg-foreground/[0.05] px-1.5 py-0.5">{kindLabel}</span>
          <span className="truncate">{proposal.taskLabel}</span>
          <span className="text-muted-foreground/60">·</span>
          <span>{proposal.timeLabel}</span>
        </p>
        {hasDiff && !editing ? (
          <div className="mt-1 flex items-center gap-1 px-1">
            <div className="inline-flex items-center rounded-lg bg-foreground/[0.04] p-0.5">
              {(
                [
                  { value: true, label: "改动" },
                  { value: false, label: "全文" },
                ] as const
              ).map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => setShowDiff(item.value)}
                  aria-pressed={showDiff === item.value}
                  className={`rounded-md px-2 py-0.5 text-2xs transition ${
                    showDiff === item.value
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <span className="ml-auto text-3xs tabular-nums text-muted-foreground/70">
              +{proposal.edit?.added ?? 0} / −{proposal.edit?.removed ?? 0}
              {proposal.edit?.truncated ? "（变更过大，仅展示前段）" : ""}
            </span>
          </div>
        ) : null}
      </div>

      {/* 正文：提案内容（签收前的文档本体）；编辑态与预览态同高，撑满剩余空间 */}
      <div
        className={
          editing
            ? "flex min-h-0 flex-1 flex-col px-3 pb-3"
            : "min-h-0 flex-1 overflow-y-auto px-3 pb-3"
        }
      >
        {editing ? (
          <>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
              placeholder="标题"
              className="w-full shrink-0 rounded-lg border border-foreground/15 bg-background/60 px-2 py-1 text-sm font-medium text-foreground outline-none focus:border-primary/60"
            />
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              className="mt-1.5 min-h-0 w-full flex-1 resize-none rounded-lg border border-foreground/15 bg-background/60 px-2 py-1.5 font-mono text-3xs leading-relaxed text-foreground outline-none focus:border-primary/60"
            />
          </>
        ) : hasDiff && showDiff && proposal.edit ? (
          <div>
            {proposal.edit.title ? (
              <p className="px-1 pb-1 text-2xs text-muted-foreground">
                标题：{proposal.docTitle ?? "（目标文档）"} →
                <span className="text-foreground"> {proposal.edit.title}</span>
              </p>
            ) : null}
            <DocDiffView lines={proposal.edit.lines} />
            {proposal.edit.truncated ? (
              <p className="mt-1 px-1 text-2xs text-muted-foreground/70">
                变更过大，仅展示前段；可切「全文」通读。
              </p>
            ) : null}
          </div>
        ) : (
          <div className="rounded-lg border border-foreground/10 bg-muted/20 px-2.5 py-2">
            {content.trim() ? (
              <Markdown source={content} />
            ) : (
              <p className="text-xs text-muted-foreground">这份提案没有正文。</p>
            )}
          </div>
        )}

        {proposal.rationale ? (
          <p className="mt-2 px-1 text-2xs leading-relaxed text-muted-foreground/80">
            理由：{proposal.rationale}
          </p>
        ) : null}
        <p className="mt-1 px-1 text-3xs text-muted-foreground/70">
          签收前不会改动任何文档；签收后新文档出现在「产出」列表里。
        </p>
      </div>

      {/* 操作区：与任务卡同一套签收 / 拒绝语义 */}
      <div className="shrink-0 border-t border-foreground/8 px-3 py-2">
        {showReject ? (
          <div className="rounded-lg border border-foreground/12 bg-card p-1.5">
            <div className="flex items-center justify-between px-0.5 pb-1">
              <span className="text-3xs text-muted-foreground">拒绝原因</span>
              <button
                type="button"
                onClick={() => setShowReject(false)}
                className="text-muted-foreground hover:text-foreground"
                aria-label="关闭"
              >
                <X className="size-3" />
              </button>
            </div>
            <div className="flex flex-col gap-0.5">
              {REJECT_REASONS.map((reason) => (
                <button
                  key={reason}
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void act("reject", reason)}
                  className="rounded px-1.5 py-1 text-left text-3xs text-muted-foreground transition hover:bg-muted/60 hover:text-foreground disabled:opacity-50"
                >
                  {REJECT_REASON_LABELS[reason]}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void act("accept")}
              className="inline-flex items-center gap-1 rounded-lg bg-foreground px-2.5 py-1 text-2xs font-medium text-background transition hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
            >
              {busy === "accept" ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Check className="size-3" />
              )}
              {editing ? "保存并接受" : "接受并转正"}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setShowReject(true)}
              className="rounded-lg border border-foreground/12 px-2.5 py-1 text-2xs text-muted-foreground transition hover:border-destructive/40 hover:text-destructive disabled:cursor-wait disabled:opacity-60"
            >
              拒绝
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                if (editing) {
                  setEditing(false);
                  setTitle(initialTitle);
                  setContent(initialContent);
                } else {
                  setEditing(true);
                }
              }}
              className="ml-auto inline-flex items-center gap-1 text-3xs text-muted-foreground transition hover:text-foreground"
            >
              <PencilLine className="size-3" />
              {editing ? "取消编辑" : "编辑后接受"}
            </button>
            <button
              type="button"
              onClick={() => router.push(`/tasks/${proposal.taskId}`)}
              className="text-3xs text-muted-foreground transition hover:text-foreground"
            >
              任务详情 →
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
