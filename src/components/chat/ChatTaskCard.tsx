"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, ListTodo, Loader2, XCircle } from "lucide-react";

import type { ChatTaskRef } from "@/lib/chat/types";
import { isInFlightTaskStatus, taskStatusMeta } from "@/lib/agent/task-status";

/**
 * 对话内任务卡（docs/05-对话与Agent/对话与Agent边界收敛方案.md D1）。
 *
 * 派发成功后才出现：显示任务类型与目标，给「看进度 / 去签收」两个出口。
 * B2 起从 Message.meta 恢复，并轮询轻量状态接口——只拉状态与提案数，
 * 不把提案正文带进对话。终态（done / failed / canceled）停止轮询。
 * 卡片不是块——正文仍是模型说的话，它是挂在消息上的状态附属物。
 */

interface TaskLiveStatus {
  status: string;
  error: string | null;
  proposals: { total: number; pending: number };
}

export function ChatTaskCard({ task }: { task: ChatTaskRef }) {
  const [live, setLive] = useState<TaskLiveStatus | null>(null);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();

    async function load() {
      try {
        const res = await fetch(`/api/agent/tasks/${task.id}/status`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { task?: TaskLiveStatus };
        if (cancelled || !data.task) return;
        setLive(data.task);
        setOffline(false);
        // 只有还在跑的才继续轮询；终态停下来，别让历史消息一直打点。
        if (isInFlightTaskStatus(data.task.status)) {
          timer = setTimeout(load, 5000);
        }
      } catch {
        // 离线 / 接口异常：保留上次状态，不再自动重试（刷新页面会重新拉）。
        if (!cancelled) setOffline(true);
      }
    }

    void load();
    return () => {
      cancelled = true;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [task.id]);

  const label = task.label || task.kind || "后台任务";
  const status = live?.status ?? "";
  const pending = live?.proposals.pending ?? 0;
  const active = !live || isInFlightTaskStatus(status);
  const failed = status === "failed";
  const expired = status === "expired";
  const canceled = status === "canceled";
  const finished = status === "done" || status === "awaiting_review";
  const statusLabel = live ? taskStatusMeta(status).label : "已派发";

  return (
    <div className="mb-2 rounded-xl border border-brand/25 bg-brand/[0.04] px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-foreground">
        {active ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-brand" aria-hidden />
        ) : failed || expired ? (
          <XCircle className="size-3.5 shrink-0 text-destructive" aria-hidden />
        ) : (
          <CheckCircle2 className="size-3.5 shrink-0 text-brand" aria-hidden />
        )}
        <ListTodo className="hidden size-3.5 shrink-0 text-brand sm:block" aria-hidden />
        <span>已派发「{label}」</span>
        <span className="rounded-full border border-foreground/12 bg-card px-1.5 py-0.5 text-3xs text-muted-foreground">
          {statusLabel}
          {finished && pending > 0 ? ` · ${pending} 条待签收` : ""}
        </span>
        <Link
          href={
            pending > 0 || status === "awaiting_review"
              ? `/tasks/${task.id}#review`
              : `/tasks/${task.id}`
          }
          className="ml-auto inline-flex items-center gap-1 text-2xs font-medium text-brand underline-offset-2 hover:underline"
        >
          {pending > 0 || status === "awaiting_review" ? "去签收" : "看进度"}
          <ArrowRight className="size-3" aria-hidden />
        </Link>
      </div>
      {task.goal ? (
        <p className="mt-1 line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
          {task.goal}
        </p>
      ) : null}
      <p className="mt-1 text-3xs text-muted-foreground/70">
        {failed && live?.error
          ? `失败：${live.error.slice(0, 120)}`
          : expired
            ? "已过期；可到任务页重新生成。"
            : canceled
              ? "已取消。"
              : offline
                ? "状态暂时取不到；任务仍在后台，稍后刷新即可。"
                : "后台运行；完成后产出待签收提案，不会直接改文档。"}
      </p>
    </div>
  );
}
