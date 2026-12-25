"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import { ProposalReviewList } from "@/components/tasks/ProposalReview";
import { TaskRerunButton } from "@/components/tasks/TaskRerunButton";
import { taskStatusDotClass } from "@/components/tasks/task-status-visual";
import { taskKindIcon } from "@/components/tasks/task-kind-visual";
import type { ChatTaskRef } from "@/lib/chat/types";
import {
  RERUNNABLE_TASK_STATUSES,
  isInFlightTaskStatus,
  taskStatusMeta,
} from "@/lib/agent/task-status";
import type { TaskKind } from "@/lib/agent/types";
import { describeTaskResult } from "@/lib/agent/results";
import { invalidateDocCaches } from "@/lib/queries/documents";
import {
  fetchTaskProposals,
  fetchTaskStatus,
  invalidateTaskCaches,
  taskProposalsKey,
  taskStatusKey,
} from "@/lib/queries/tasks";
import { cn } from "@/lib/utils";
import { useOptionalChatWorkspace } from "./chat-workspace-context";

/**
 * 对话内任务工作卡（边界方案 D1 的派发通知 → 任务对话收敛方案 P2）。
 *
 * Qoder 式任务卡：把一次后台任务的完整生命周期收在消息里——
 *   - 运行中：步骤时间线（第几步、做了什么）、排队时可取消；
 *   - 完成后：摘要 + 内嵌待签收提案（复用工作台的 ProposalReviewList，可逐条/批量签收）；
 *   - 失败 / 取消 / 过期：原因 + 重跑入口（重跑留在原会话，见 rerun.ts）；
 *   - 重跑后卡片自动切到新任务（状态 / 步骤 / 提案全部重置），旧任务仍可在历史里查看。
 *
 * 数据两条接口分开：状态轻量、运行中短轮询（2.5s，页面隐藏由 Query 暂停）；
 * 提案正文按需拉取，不跟着轮询走。卡片仍挂在 Message.meta 上，不是块——
 * 不改变块协议，也不绕过提案制（签收走既有审阅接口，模型不代签）。
 */

const POLL_MS = 2500;

export function ChatTaskCard({ task }: { task: ChatTaskRef }) {
  const queryClient = useQueryClient();
  // 可选：独立挂载（单测 / 预览）时没有工作台上下文，只是不做右栏联动。
  const workspace = useOptionalChatWorkspace();
  const revealOutput = workspace?.revealOutput;
  const previousStatusRef = useRef<string | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [rerunTaskId, setRerunTaskId] = useState<string | null>(null);

  const statusQuery = useQuery({
    queryKey: taskStatusKey(task.id),
    queryFn: ({ signal }) => fetchTaskStatus(task.id, signal),
    // 只有仍在后台跑（含排队）才继续轮询；终态停下来，别让历史消息一直打点。
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return !status || isInFlightTaskStatus(status) ? POLL_MS : false;
    },
  });
  const live = statusQuery.data ?? null;
  const status = live?.status ?? "";
  const inFlight = !live || isInFlightTaskStatus(status);
  const pending = live?.proposals.pending ?? 0;

  const proposalsQuery = useQuery({
    queryKey: taskProposalsKey(task.id),
    queryFn: ({ signal }) => fetchTaskProposals(task.id, signal),
    enabled: live !== null && status === "awaiting_review" && pending > 0,
  });

  /**
   * 刚签收 / 拒绝掉的提案 id：本地先行剔除，不等重新取数。
   *
   * 签收后提案列表与任务状态是**两个**请求：列表先空、状态后到（其间
   * `live.proposals.pending` 仍是旧值）。此前只看状态里的 pending，
   * 于是中间会露出一段"待签收提案 · N 条"的空壳（半截卡片），等到状态
   * 回来才整块收掉。剔除了就没有这个中间态。
   */
  const [processedIds, setProcessedIds] = useState<ReadonlySet<string>>(new Set());
  const proposals = useMemo(
    () => (proposalsQuery.data ?? []).filter((p) => !processedIds.has(p.id)),
    [proposalsQuery.data, processedIds],
  );
  // 列表取到过就只认列表（它是提案的准确集合）；没取到才用状态里的计数。
  const pendingCount =
    proposalsQuery.data !== undefined ? proposals.length : pending;
  const showProposals =
    live !== null && status === "awaiting_review" && pendingCount > 0;

  // 状态 / 待签收数 / 产出变化 → 同步左栏会话摘要、工作台任务板与对话产出。
  // 观察到「在跑 → 终态且交付了文档」时联动右栏自动弹出（刷新后首次即终态不触发）。
  const liveStatus = live?.status ?? null;
  const livePending = live ? live.proposals.pending : 0;
  const liveDeliverable = live?.deliverableDocId ?? null;
  useEffect(() => {
    if (!liveStatus) return;
    invalidateTaskCaches(queryClient);
    if (liveDeliverable) invalidateDocCaches(queryClient);
    const previous = previousStatusRef.current;
    previousStatusRef.current = liveStatus;
    if (
      previous !== null &&
      isInFlightTaskStatus(previous) &&
      !isInFlightTaskStatus(liveStatus) &&
      liveDeliverable &&
      revealOutput
    ) {
      revealOutput({ docId: liveDeliverable, source: "task_deliverable" });
    }
  }, [liveStatus, livePending, liveDeliverable, queryClient, revealOutput]);

  async function cancelQueued() {
    setCanceling(true);
    try {
      const res = await fetch(`/api/agent/tasks/${task.id}/cancel`, {
        method: "POST",
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      toast.success("已取消排队中的任务");
      invalidateTaskCaches(queryClient, task.id);
      await queryClient.refetchQueries({ queryKey: taskStatusKey(task.id) });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "取消失败");
    } finally {
      setCanceling(false);
    }
  }

  const label = task.label || task.kind || "后台任务";
  const KindIcon = taskKindIcon(task.kind);
  const statusLabel = live ? taskStatusMeta(status).label : "已派发";
  const failed = status === "failed";
  const expired = status === "expired";
  const canceled = status === "canceled";
  const events = live?.events ?? [];
  // 已重跑（本地点击或刷新后读到取代标记）：卡片整体切到新任务，状态 / 步骤 / 提案重置。
  const nextTaskId = rerunTaskId ?? live?.supersededByTaskId ?? null;
  if (nextTaskId && nextTaskId !== task.id) {
    return <ChatTaskCard key={nextTaskId} task={{ ...task, id: nextTaskId }} />;
  }
  const canRerun =
    live !== null &&
    (RERUNNABLE_TASK_STATUSES as readonly string[]).includes(status);
  const result = live
    ? describeTaskResult({
        kind: task.kind as TaskKind,
        status,
        taskId: task.id,
        pendingProposals: pendingCount,
        deliverableDocId: live.deliverableDocId,
        partialReason: live.partialReason,
      })
    : null;
  const deliverableResult =
    result && !result.href.startsWith(`/tasks/${task.id}`) ? result : null;

  return (
    <div className="mb-2 rounded-2xl border border-brand/25 bg-brand/[0.04] px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-foreground">
        {inFlight ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-brand" aria-hidden />
        ) : failed || expired ? (
          <XCircle className="size-3.5 shrink-0 text-destructive" aria-hidden />
        ) : (
          <CheckCircle2 className="size-3.5 shrink-0 text-brand" aria-hidden />
        )}
        <KindIcon className="size-3.5 shrink-0 text-brand" aria-hidden />
        <span>已派发「{label}」</span>
        <span className="inline-flex items-center gap-1 rounded-full border border-foreground/12 bg-card px-1.5 py-0.5 text-3xs font-normal text-muted-foreground">
          {live ? (
            <span
              className={cn(
                "size-1.5 rounded-full",
                taskStatusDotClass(status),
              )}
              aria-hidden
            />
          ) : null}
          {statusLabel}
          {live && pendingCount > 0 ? ` · ${pendingCount} 条待签收` : ""}
        </span>
        {live?.partialReason ? (
          <span className="inline-flex items-center rounded-full border border-warning/40 bg-warning/[0.06] px-1.5 py-0.5 text-3xs font-normal text-warning">
            部分完成
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          {status === "queued" ? (
            <button
              type="button"
              disabled={canceling}
              onClick={() => void cancelQueued()}
              className="inline-flex items-center gap-1 rounded-lg border border-foreground/12 px-2 py-0.5 text-3xs font-normal text-muted-foreground transition hover:border-destructive/40 hover:text-destructive disabled:cursor-wait disabled:opacity-60"
            >
              {canceling ? <Loader2 className="size-3 animate-spin" /> : null}
              取消
            </button>
          ) : null}
          <Link
            href={`/tasks/${task.id}`}
            className="inline-flex items-center gap-1 text-2xs font-medium text-brand underline-offset-2 hover:underline"
          >
            任务详情
            <ArrowRight className="size-3" aria-hidden />
          </Link>
        </div>
      </div>

      {task.goal ? (
        <p className="mt-1 line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
          {task.goal}
        </p>
      ) : null}

      {/* 步骤时间线：每步一行，只写动作摘要（不刷 token 流）。 */}
      {events.length > 0 ? (
        <ol className="mt-2.5 space-y-1 border-l border-brand/20 pl-3">
          {events.map((event) => (
            <li
              key={event.ordinal}
              className={cn(
                "relative text-2xs leading-relaxed",
                event.type === "finish"
                  ? "text-foreground/80"
                  : "text-muted-foreground",
              )}
            >
              <span
                className={cn(
                  "absolute -left-[17px] top-1.5 size-1.5 rounded-full",
                  event.type === "finish" ? "bg-brand" : "bg-brand/40",
                )}
                aria-hidden
              />
              {event.summary}
            </li>
          ))}
          {inFlight ? (
            <li className="relative flex items-center gap-1.5 text-2xs text-brand">
              <span
                className="absolute -left-[17px] top-1.5 size-1.5 rounded-full bg-brand motion-safe:animate-pulse"
                aria-hidden
              />
              <Loader2 className="size-2.5 animate-spin" aria-hidden />
              继续处理中…
            </li>
          ) : null}
        </ol>
      ) : inFlight ? (
        <p className="mt-2 flex items-center gap-1.5 text-2xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin text-brand" aria-hidden />
          后台运行中，稍后会自动刷新进度。
        </p>
      ) : null}

      {/* 完成摘要与已落库产出入口（体检报告 / 主题页 / 简报） */}
      {live && !inFlight && live.summary ? (
        <p className="mt-2 rounded-lg border border-foreground/10 bg-card/60 px-2.5 py-1.5 text-2xs leading-relaxed text-foreground/80">
          {live.summary}
        </p>
      ) : null}
      {live && !inFlight && deliverableResult ? (
        <Link
          href={deliverableResult.href}
          className="mt-1.5 inline-flex items-center gap-1 text-2xs font-medium text-brand underline-offset-2 hover:underline"
        >
          {deliverableResult.cta} →
        </Link>
      ) : null}

      {/* 失败 / 取消 / 过期：说明 + 重跑（留在原会话） */}
      {failed || expired || canceled ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-2xs">
          <span className="text-muted-foreground">
            {failed
              ? `失败：${(live?.error ?? "未知原因").slice(0, 120)}`
              : expired
                ? "已过期；可以重新派发。"
                : "已取消。"}
          </span>
          {canRerun ? (
            <TaskRerunButton
              taskId={task.id}
              label="重新派发"
              onRerun={async (newTaskId) => {
                setRerunTaskId(newTaskId);
                toast.success("已重新派发任务");
                invalidateTaskCaches(queryClient, task.id);
              }}
            />
          ) : null}
          <Link
            href={`/tasks/${task.id}`}
            className="text-muted-foreground transition hover:text-foreground"
          >
            查看历史
          </Link>
        </div>
      ) : null}

      {statusQuery.isError && !live ? (
        <p className="mt-2 text-3xs text-muted-foreground/70">
          状态暂时取不到；任务仍在后台，稍后刷新页面即可。
        </p>
      ) : null}

      {/* 待签收提案：内嵌审阅（复用工作台的提案列表，签收后列表与状态一起刷新） */}
      {showProposals ? (
        <div className="mt-3 border-t border-foreground/8 pt-2.5">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-2xs font-medium text-foreground">
              待签收提案 · {pendingCount} 条
            </p>
            <p className="text-3xs text-muted-foreground/70">
              签收前不会改动文档
            </p>
          </div>
          {proposalsQuery.isPending ? (
            <p className="flex items-center gap-1.5 text-2xs text-muted-foreground">
              <Loader2 className="size-3 animate-spin" />
              正在加载提案…
            </p>
          ) : proposalsQuery.isError ? (
            <p className="text-2xs text-destructive">
              提案加载失败，可到任务详情查看。
            </p>
          ) : (
            <ProposalReviewList
              proposals={proposals}
              groupByTask={false}
              emptyState={null}
              onChanged={async (processedIds) => {
                // 先本地剔除（立刻收掉半截空壳），再后台重取状态与提案。
                setProcessedIds((current) => new Set([...current, ...processedIds]));
                invalidateTaskCaches(queryClient, task.id);
                // 签收新建文档后让「产出」Tab / 自动弹出检测看到新文档。
                invalidateDocCaches(queryClient);
                void queryClient.refetchQueries({
                  queryKey: taskProposalsKey(task.id),
                });
                void queryClient.refetchQueries({
                  queryKey: taskStatusKey(task.id),
                });
              }}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}
