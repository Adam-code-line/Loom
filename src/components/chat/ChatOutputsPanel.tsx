"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, FileText, Inbox, Loader2 } from "lucide-react";

import type { PendingProposalView } from "@/components/tasks/ProposalReview";
import type { DocSummary } from "@/lib/documents/types";
import { docKindLabel } from "@/lib/documents/taxonomy";
import { formatRelativeTime } from "@/lib/format";
import {
  conversationOutputsKey,
  fetchConversationOutputs,
  invalidateDocCaches,
} from "@/lib/queries/documents";
import {
  conversationProposalsKey,
  conversationChangesKey,
  fetchConversationChanges,
  fetchConversationProposals,
  invalidateTaskCaches,
} from "@/lib/queries/tasks";
import { cn } from "@/lib/utils";
import { diffBadgeText } from "@/components/docs/DocDiffView";
import type { ConversationChangeView } from "@/lib/agent/conversation-changes.server";
import { ChangePreviewPane } from "./ChangePreviewPane";
import { DocPreviewPane } from "./DocPreviewPane";
import {
  isDocProposal,
  ProposalPreviewPane,
} from "./ProposalPreviewPane";

/**
 * 对话右栏「产出」Tab：当前对话产出的文档 + **待签收提案** + **已签收改动**。
 *
 *   - 产出列表：对话沉淀 + 任务交付物（含草稿），`Document.sourceConversationId` 收口；
 *   - 待签收提案：本会话任务产出、尚未转正的文档（新建 / 合并 / 整篇改写），
 *     点开在右栏读全文、就地编辑后接受或拒绝——签收后它才变成正式文档；
 *   - 本次改动：已签收、对**已有文档**的改动（整篇改写 / 相关主题 / 标签 / 移动），
 *     读的是签收时快照的 diff；本会话新建的文档只在产出行加徽章，不重复占一行。
 *
 * 三组数据都复用既有读模型（`fetchConversationOutputs` / `fetchConversationProposals` /
 * `fetchConversationChanges`），列表点开都在本栏内嵌预览，不整页跳转。
 * 「新产出自动打开」是本地偏好（默认开）。
 */
export function ChatOutputsPanel({
  conversationId,
  selectedId,
  onSelect,
  selectedProposalId,
  onSelectProposal,
  selectedChangeId,
  onSelectChange,
  autoOpen,
  onAutoOpenChange,
  newOutputIds = [],
}: {
  conversationId: string | null;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** 当前打开的待签收提案 id（与改动 / 文档预览互斥）。 */
  selectedProposalId: string | null;
  onSelectProposal: (id: string | null) => void;
  /** 当前打开的改动条目（存提案 id，与文档 / 提案预览互斥）。 */
  selectedChangeId: string | null;
  onSelectChange: (proposalId: string | null) => void;
  autoOpen: boolean;
  onAutoOpenChange: (enabled: boolean) => void;
  /** 新产生、尚未点开的产出 id：列表行显示「新」点。 */
  newOutputIds?: readonly string[];
}) {
  const queryClient = useQueryClient();

  const outputQuery = useQuery({
    queryKey: conversationOutputsKey(conversationId ?? ""),
    queryFn: ({ signal }) => fetchConversationOutputs(conversationId ?? "", signal),
    enabled: Boolean(conversationId),
    staleTime: 0,
    refetchOnMount: "always",
  });
  const outputs = outputQuery.data ?? [];

  const proposalsQuery = useQuery({
    queryKey: conversationProposalsKey(conversationId ?? ""),
    queryFn: ({ signal }) => fetchConversationProposals(conversationId ?? "", signal),
    enabled: Boolean(conversationId),
    staleTime: 0,
    refetchOnMount: "always",
  });
  // 只有带正文的提案能当"文档"预览；标签 / 移动 / 结构调整仍在任务卡签收。
  const proposals = (proposalsQuery.data ?? []).filter(isDocProposal);

  // 已签收的改动（按文档聚合）：本会话新建的文档只在产出行加徽章，不重复占一行。
  const changesQuery = useQuery({
    queryKey: conversationChangesKey(conversationId ?? ""),
    queryFn: ({ signal }) => fetchConversationChanges(conversationId ?? "", signal),
    enabled: Boolean(conversationId),
    staleTime: 0,
    refetchOnMount: "always",
  });
  const changes = changesQuery.data ?? [];
  const changeByDocId = new Map<string, ConversationChangeView>(
    changes.map((change) => [change.docId, change]),
  );
  const outputIds = new Set(outputs.map((doc) => doc.id));
  const standaloneChanges = changes.filter((change) => !outputIds.has(change.docId));

  // 提案已在别处签收 / 拒绝（任务卡、工作台）→ 自动退回列表，避免停在一份已处理的稿子上。
  useEffect(() => {
    if (!selectedProposalId || !proposalsQuery.data) return;
    if (!proposalsQuery.data.some((proposal) => proposal.id === selectedProposalId)) {
      onSelectProposal(null);
    }
  }, [selectedProposalId, proposalsQuery.data, onSelectProposal]);

  /** 签收 / 拒绝后：提案列表、产出列表与改动列表都要重取（转正 / 改动后立刻反映）。 */
  async function afterDecision() {
    invalidateTaskCaches(queryClient);
    invalidateDocCaches(queryClient);
    await Promise.all([
      queryClient.refetchQueries({ queryKey: conversationProposalsKey(conversationId ?? "") }),
      queryClient.refetchQueries({ queryKey: conversationOutputsKey(conversationId ?? "") }),
      queryClient.refetchQueries({ queryKey: conversationChangesKey(conversationId ?? "") }),
    ]);
    onSelectProposal(null);
  }

  if (selectedProposalId) {
    const selected = proposals.find((proposal) => proposal.id === selectedProposalId) ?? null;
    if (selected) {
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          <ProposalPreviewPane
            key={selected.id}
            proposal={selected}
            onBack={() => onSelectProposal(null)}
            onDecided={afterDecision}
          />
        </div>
      );
    }
    if (proposalsQuery.isPending) {
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          加载中…
        </div>
      );
    }
  }

  if (selectedChangeId) {
    const selected = changes.find((change) => change.proposalId === selectedChangeId) ?? null;
    if (selected) {
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          <ChangePreviewPane
            key={selected.proposalId}
            change={selected}
            onBack={() => onSelectChange(null)}
          />
        </div>
      );
    }
    if (changesQuery.isPending) {
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          加载中…
        </div>
      );
    }
  }

  if (selectedId) {
    const selected = outputs.find((item) => item.id === selectedId) ?? null;
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <DocPreviewPane
          key={selectedId}
          docId={selectedId}
          onBack={() => onSelect(null)}
          backTitle="返回产出列表"
          metaLabel={selected ? outputMetaLabel(selected) : null}
        />
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
      <div className="flex items-center justify-between gap-2 px-1.5 pt-1">
        <p className="min-w-0 truncate text-2xs text-muted-foreground">
          本对话产出的文档（含任务报告）
        </p>
        <button
          type="button"
          role="switch"
          aria-checked={autoOpen}
          aria-label="新产出自动在右栏打开"
          title="任务完成或对话产生新文档 / 待签收提案时，自动在右栏打开预览"
          onClick={() => onAutoOpenChange(!autoOpen)}
          className="inline-flex shrink-0 items-center gap-1.5 text-3xs text-muted-foreground transition hover:text-foreground"
        >
          <span>自动打开</span>
          <span
            className={cn(
              "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors",
              autoOpen ? "border-brand/50 bg-brand/80" : "border-foreground/15 bg-muted",
            )}
          >
            <span
              className={cn(
                "absolute top-0.5 size-3 rounded-full bg-background shadow-sm transition-[left]",
                autoOpen ? "left-[14px]" : "left-0.5",
              )}
            />
          </span>
        </button>
      </div>

      {!conversationId ? (
        <p className="px-1.5 py-3 text-2xs text-muted-foreground">
          发送消息并沉淀为文档后，本对话的产出会出现在这里。
        </p>
      ) : (
        <>
          {/* 待签收提案：签收前的文档本体，点开读全文 / 就地编辑后签收 */}
          {proposalsQuery.error ? (
            <p className="mx-1.5 mt-2 rounded-lg border border-warning/30 bg-warning/[0.04] px-2 py-1.5 text-2xs text-warning">
              待签收提案加载失败，可到对话任务卡处理。
            </p>
          ) : null}
          {proposalsQuery.isPending ? null : proposals.length > 0 ? (
            <section aria-label="待签收提案" className="mt-2">
              <div className="flex items-baseline justify-between gap-2 px-1.5">
                <p className="text-2xs font-medium text-muted-foreground">
                  待签收提案 · {proposals.length} 条
                </p>
                <span className="shrink-0 text-3xs text-muted-foreground/70">
                  签收前不改动文档
                </span>
              </div>
              <ul className="mt-1 space-y-0.5">
                {proposals.map((proposal) => (
                  <li key={proposal.id}>
                    <ProposalRow proposal={proposal} onOpen={() => onSelectProposal(proposal.id)} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {/* 本次改动：已签收、对已有文档的改动（diff 是签收时的快照） */}
          {changesQuery.error ? (
            <p className="mx-1.5 mt-2 rounded-lg border border-warning/30 bg-warning/[0.04] px-2 py-1.5 text-2xs text-warning">
              改动记录加载失败，可到文档页查看版本历史。
            </p>
          ) : null}
          {changesQuery.isPending ? null : standaloneChanges.length > 0 ? (
            <section aria-label="本次改动" className="mt-2">
              <div className="flex items-baseline justify-between gap-2 px-1.5">
                <p className="text-2xs font-medium text-muted-foreground">
                  本次改动 · {standaloneChanges.length} 篇
                </p>
                <span className="shrink-0 text-3xs text-muted-foreground/70">已签收</span>
              </div>
              <ul className="mt-1 space-y-0.5">
                {standaloneChanges.map((change) => (
                  <li key={change.proposalId}>
                    <ChangeRow
                      change={change}
                      onOpen={() => onSelectChange(change.proposalId)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {outputQuery.isPending ? (
            <p className="flex items-center gap-2 px-1.5 py-3 text-2xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              加载中…
            </p>
          ) : outputQuery.error ? (
            <p className="mx-1.5 mt-1.5 rounded-lg border border-destructive/30 bg-destructive/[0.04] px-2 py-1.5 text-2xs text-destructive">
              {outputQuery.error.message}
            </p>
          ) : outputs.length === 0 && proposals.length === 0 && changes.length === 0 ? (
            <p className="px-1.5 py-3 text-2xs text-muted-foreground">
              本对话还没有产出文档。可在回答下方点「存为文档」，或在对话里派发整理 / 体检任务。
            </p>
          ) : outputs.length === 0 && proposals.length > 0 && changes.length === 0 ? (
            <p className="px-1.5 py-3 text-2xs text-muted-foreground">
              还没有已转正的产出文档；签收上面的提案后，它就会出现在这里。
            </p>
          ) : outputs.length === 0 ? null : (
            <ul className="mt-1 space-y-0.5">
              {outputs.map((doc) => (
                <OutputRow
                  key={doc.id}
                  doc={doc}
                  isNew={newOutputIds.includes(doc.id)}
                  change={changeByDocId.get(doc.id) ?? null}
                  onOpen={() => onSelect(doc.id)}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/** 产出条目类型徽标：空类型 / 未知类型不显示（降级集中由 docKindLabel 处理）。 */
function outputMetaLabel(doc: DocSummary): string | null {
  if (!doc.docKind) return null;
  const label = docKindLabel(doc.docKind);
  return label && label !== "未分类" ? label : null;
}

/** 待签收提案一行：标题 + 类型 + 所属任务；点开在本栏预览。 */
function ProposalRow({
  proposal,
  onOpen,
}: {
  proposal: PendingProposalView;
  onOpen: () => void;
}) {
  const title =
    proposal.newDoc?.title ??
    proposal.merge?.title ??
    proposal.edit?.title ??
    proposal.docTitle ??
    "未命名提案";
  const meta = proposal.newDoc?.docKind ?? null;
  return (
    <button
      type="button"
      onClick={onOpen}
      title="在右栏预览并签收这份提案"
      className="flex w-full items-start gap-2 rounded-lg px-1.5 py-2 text-left transition-colors hover:bg-foreground/[0.04]"
    >
      <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-xs font-medium text-foreground">{title}</span>
          <span className="shrink-0 rounded border border-warning/40 bg-warning/[0.08] px-1 text-3xs text-warning">
            待签收
          </span>
          {meta ? (
            <span className="shrink-0 text-3xs text-muted-foreground/70">{meta}</span>
          ) : null}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted-foreground">
          <span className="shrink-0">{proposal.taskLabel}</span>
          <span className="text-muted-foreground/50">·</span>
          <span className="shrink-0">{proposal.timeLabel}</span>
          {proposal.rationale ? <span className="truncate">· {proposal.rationale}</span> : null}
        </span>
      </span>
    </button>
  );
}

/** 本次改动一行：标题 + 改动规模 / 摘要 + 类型与次数；点开看 diff 快照。 */
function ChangeRow({
  change,
  onOpen,
}: {
  change: ConversationChangeView;
  onOpen: () => void;
}) {
  const badge = diffBadgeText(change.diff);
  return (
    <button
      type="button"
      onClick={onOpen}
      title="在右栏查看这次改动"
      className="flex w-full items-start gap-2 rounded-lg px-1.5 py-2 text-left transition-colors hover:bg-foreground/[0.04]"
    >
      <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-xs font-medium text-foreground">{change.docTitle}</span>
          <span className="shrink-0 rounded border border-foreground/15 bg-foreground/[0.04] px-1 text-3xs text-muted-foreground">
            {change.kindLabel}
          </span>
          {badge ? (
            <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">{badge}</span>
          ) : null}
          {change.count > 1 ? (
            <span className="shrink-0 text-3xs text-muted-foreground/70">
              改过 {change.count} 次
            </span>
          ) : null}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted-foreground">
          <span className="shrink-0">{change.taskLabel}</span>
          <span className="text-muted-foreground/50">·</span>
          <span className="shrink-0">{change.timeLabel}</span>
          {change.summary ? <span className="truncate">· {change.summary}</span> : null}
        </span>
      </span>
    </button>
  );
}

function OutputRow({
  doc,
  isNew,
  change,
  onOpen,
}: {
  doc: DocSummary;
  isNew: boolean;
  /** 该文档在本会话也被改过：只在产出行加改动徽章，不重复出现在「本次改动」组。 */
  change?: ConversationChangeView | null;
  onOpen: () => void;
}) {
  const kindLabel = outputMetaLabel(doc);
  const badge = diffBadgeText(change?.diff ?? null);
  return (
    <li className="group relative flex items-start gap-2 rounded-lg px-1.5 py-2 transition-colors hover:bg-foreground/[0.04]">
      <button
        type="button"
        onClick={onOpen}
        title="在右栏预览这份产出"
        className="flex min-w-0 flex-1 items-start gap-2 text-left"
      >
        {doc.inbox ? (
          <Inbox className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            {isNew ? (
              <span
                className="size-1.5 shrink-0 rounded-full bg-brand"
                aria-label="新产出"
                title="本次对话新产生"
              />
            ) : null}
            <span className="truncate text-xs font-medium text-foreground">{doc.title}</span>
            {kindLabel ? (
              <span className="shrink-0 rounded-full bg-foreground/[0.05] px-1.5 py-0.5 text-3xs text-muted-foreground">
                {kindLabel}
              </span>
            ) : null}
            {badge ? (
              <span
                className="shrink-0 text-3xs tabular-nums text-muted-foreground"
                title="本对话对这篇文档的改动规模"
              >
                {badge}
              </span>
            ) : null}
            {doc.inbox ? (
              <span className="shrink-0 rounded bg-warning/10 px-1 text-3xs text-warning">
                草稿
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted-foreground">
            <span className="shrink-0">{formatRelativeTime(doc.updatedAt)}</span>
            {doc.excerpt ? <span className="truncate">{doc.excerpt}</span> : null}
          </span>
        </span>
      </button>
      <Link
        href={`/docs/${doc.id}`}
        title="在文档页打开（可编辑）"
        className="mt-0.5 shrink-0 rounded-md p-1 text-muted-foreground opacity-0 transition hover:bg-muted/60 hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
      >
        <span className="sr-only">在文档页打开</span>
        <ExternalLink className="size-3" />
      </Link>
    </li>
  );
}
