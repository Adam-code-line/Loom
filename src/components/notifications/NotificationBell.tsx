"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertCircle, Bell, BookOpen, CheckCircle2, Loader2, MessageSquare } from "lucide-react";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { NotificationProposalCard } from "./NotificationProposalCard";

import {
  isActionable,
  isInformational,
  type BuiltFeed,
  type InformationalNotificationItem,
  type NotificationItem,
} from "@/lib/notifications/feed";
import { taskBoardKey } from "@/lib/queries/tasks";

/**
 * 全局通知中心（.trae/documents/通知中心与任务台轻量化_plan.md）。
 *
 * 合并四路：待签收提案（内联快签）/ 最近任务完成与失败 / 协作动态 / 知识库更新聚合项。
 * 挂在 AppShell 右上角 fixed 定位，覆盖所有应用页。轮询 /api/notifications：
 *   - 空闲 60s，有在途任务时 15s（完成更快被发现）；
 *   - 后台标签页不打 API（refetchIntervalInBackground:false）。
 *
 * 关闭面板才标已见（对齐原 ActivityBell 的"关面板算看过"语义）；待签收
 * 提案是 actionable，不在标已见里清——留到被签收；知识库聚合项同样不在
 * 此处清——与「自你上次来」共用 wikiSeenAt，打开「全部」推进游标即已读。
 */

const POLL_IDLE_MS = 60_000;
const POLL_ACTIVE_MS = 15_000;
const LOW_RISK_BATCH_LIMIT = 50;

export function NotificationBell() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [batching, setBatching] = useState(false);

  const { data } = useQuery<BuiltFeed>({
    queryKey: ["notifications"],
    queryFn: async () => {
      const res = await fetch("/api/notifications");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as BuiltFeed;
    },
    refetchInterval: (query) =>
      (query.state.data?.inFlight ?? 0) > 0 ? POLL_ACTIVE_MS : POLL_IDLE_MS,
    refetchIntervalInBackground: false,
    staleTime: 10_000,
  });

  // 瞬态 toast：首次加载的快照不弹（避免一进来把历史完成全弹一遍），
  // 之后轮询新出现的项才弹一次（ref 去重）。
  const knownIds = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!data) return;
    const prev = knownIds.current;
    const current = new Set(data.items.map((i) => i.id));
    if (prev) {
      const newProposals = data.items.filter(
        (i) => i.type === "proposal" && !prev.has(i.id),
      ) as Extract<NotificationItem, { type: "proposal" }>[];
      const newTasks = data.items.filter(
        (i) => i.type === "task" && !prev.has(i.id),
      ) as Extract<NotificationItem, { type: "task" }>[];

      if (newProposals.length === 1) {
        toast.message("有新提案待签收", { description: newProposals[0].title });
      } else if (newProposals.length > 1) {
        toast.message(`${newProposals.length} 条新提案待签收`);
      }
      for (const t of newTasks) {
        if (t.outcome === "failed") {
          toast.error(`${t.taskKindLabel} 失败`, { description: t.detail });
        } else {
          toast.success(`${t.taskKindLabel} 完成`, { description: t.detail });
        }
      }
    }
    knownIds.current = current;
  }, [data]);

  // 关闭面板时标已见：推进任务游标 + 协作标已读。
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    void (async () => {
      try {
        await fetch("/api/notifications", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ markSeen: true }),
        });
        await queryClient.invalidateQueries({ queryKey: ["notifications"] });
      } catch {
        // 网络失败不打断浏览；下次轮询徽标会恢复。
      }
    })();
  }, [open, queryClient]);

  const items = data?.items ?? [];
  const unread = data?.unreadCount ?? 0;
  const actionable = items.filter(isActionable);
  const informational = items.filter(isInformational);
  // 低风险批量：只含 tag / move / links（feed 的 lowRisk 来自同一 LOW_RISK_PROPOSAL_KINDS）。
  const lowRiskProposals = actionable.filter(
    (item): item is Extract<NotificationItem, { type: "proposal" }> =>
      item.type === "proposal" && item.lowRisk,
  );
  const batchIds = lowRiskProposals
    .slice(0, LOW_RISK_BATCH_LIMIT)
    .map((item) => item.proposalId);

  async function batchAcceptLowRisk() {
    if (batchIds.length === 0) return;
    setBatching(true);
    try {
      const res = await fetch("/api/agent/proposals/batch-accept", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: batchIds }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        results?: Array<{ id: string; status: string }>;
      };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      const results = data.results ?? [];
      const ok = results.filter((r) => r.status === "accepted").length;
      const stale = results.filter((r) => r.status === "stale").length;
      const failed = results.length - ok - stale;
      const message = `批量签收完成：接受 ${ok} 条${stale ? `，失效 ${stale} 条` : ""}${
        failed ? `，失败 ${failed} 条` : ""
      }。`;
      if (failed > 0) toast.warning(message);
      else toast.success(message);
      await queryClient.invalidateQueries({ queryKey: ["notifications"] });
      void queryClient.invalidateQueries({ queryKey: taskBoardKey() });
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "批量签收失败");
    } finally {
      setBatching(false);
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title="通知"
          aria-label={unread > 0 ? `通知，${unread} 条未读` : "通知"}
          className="relative inline-flex size-8 items-center justify-center rounded-md border border-foreground/12 bg-card text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground"
        >
          <Bell className="size-4" />
          {unread > 0 ? (
            <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-primary px-1 text-center text-3xs font-medium leading-4 text-primary-foreground">
              {unread > 99 ? "99+" : unread}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>

      <PopoverContent className="w-80 p-2" align="end">
        <p className="px-2 py-1 text-2xs font-medium text-muted-foreground">通知</p>

        {items.length === 0 ? (
          <p className="px-2 py-3 text-2xs text-muted-foreground">暂无新通知。</p>
        ) : (
          <div className="max-h-96 space-y-2 overflow-y-auto pr-0.5">
            {actionable.length > 0 ? (
              <section className="space-y-1.5">
                <p className="px-1 pt-1 text-3xs font-medium uppercase tracking-wider text-muted-foreground">
                  待处理
                </p>
                {lowRiskProposals.length >= 2 ? (
                  <button
                    type="button"
                    disabled={batching}
                    onClick={() => void batchAcceptLowRisk()}
                    title={
                      lowRiskProposals.length > LOW_RISK_BATCH_LIMIT
                        ? `单次最多批量接受 ${LOW_RISK_BATCH_LIMIT} 条，其余会在刷新后继续列出`
                        : undefined
                    }
                    className="flex w-full items-center justify-center gap-1 rounded-lg border border-foreground/12 px-2 py-1 text-2xs text-foreground transition hover:border-foreground/25 hover:bg-foreground/[0.04] disabled:cursor-wait disabled:opacity-60"
                  >
                    {batching ? <Loader2 className="size-3 animate-spin" /> : null}
                    接受 {batchIds.length} 条低风险建议
                  </button>
                ) : null}
                <ul className="space-y-1.5">
                  {actionable.map((item) =>
                    item.type === "proposal" ? (
                      <NotificationProposalCard key={item.id} proposal={item} />
                    ) : (
                      <TaskRow
                        key={item.id}
                        item={item}
                        onOpen={() => {
                          setOpen(false);
                          router.push(`/tasks/${item.taskId}`);
                        }}
                      />
                    ),
                  )}
                </ul>
              </section>
            ) : null}

            {informational.length > 0 ? (
              <section className="space-y-0.5 border-t border-foreground/10 pt-2">
                <p className="px-1 text-3xs font-medium uppercase tracking-wider text-muted-foreground">
                  最近动态
                </p>
                <ul>
                  {informational.map((item) => (
                    <InformationalRow
                      key={item.id}
                      item={item}
                      onNavigate={(href) => {
                        setOpen(false);
                        router.push(href);
                      }}
                    />
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        )}

        <Link
          href="/today?view=all"
          onClick={() => setOpen(false)}
          className="mt-1 block rounded-lg px-2 py-1.5 text-center text-2xs text-muted-foreground transition hover:bg-foreground/[0.04] hover:text-foreground"
        >
          全部任务 →
        </Link>
      </PopoverContent>
    </Popover>
  );
}

function TaskRow({
  item,
  onOpen,
}: {
  item: Extract<NotificationItem, { type: "task" }>;
  onOpen: () => void;
}) {
  const failed = item.outcome === "failed";
  const Icon = failed ? AlertCircle : CheckCircle2;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-start gap-2 rounded-lg px-1.5 py-1.5 text-left transition hover:bg-foreground/[0.04]"
      >
        <Icon
          className={`mt-0.5 size-3.5 shrink-0 ${failed ? "text-destructive" : "text-brand"}`}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs text-foreground">
            <span className="text-muted-foreground">{item.taskKindLabel}</span>
            {item.title ? ` · ${item.title}` : ""}
          </span>
          <span className="mt-0.5 block truncate text-3xs text-muted-foreground">
            {item.detail}
          </span>
        </span>
        <span className="shrink-0 pt-0.5 text-3xs text-muted-foreground/70">
          {item.timeLabel}
        </span>
      </button>
    </li>
  );
}

function InformationalRow({
  item,
  onNavigate,
}: {
  item: InformationalNotificationItem;
  onNavigate: (href: string) => void;
}) {
  switch (item.type) {
    case "task":
      return <TaskRow item={item} onOpen={() => onNavigate(`/tasks/${item.taskId}`)} />;
    case "collab":
      return <CollabRow item={item} onOpen={() => onNavigate(`/docs/${item.documentId}`)} />;
    case "knowledge":
      return <KnowledgeRow item={item} onOpen={() => onNavigate(item.href)} />;
    default: {
      const exhaustive: never = item;
      return exhaustive;
    }
  }
}

function KnowledgeRow({
  item,
  onOpen,
}: {
  item: Extract<NotificationItem, { type: "knowledge" }>;
  onOpen: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-start gap-2 rounded-lg px-1.5 py-1.5 text-left transition hover:bg-foreground/[0.04]"
      >
        <BookOpen className="mt-0.5 size-3.5 shrink-0 text-brand" />
        <span className="min-w-0 flex-1">
          <span className="block text-xs text-foreground">{item.text}</span>
          <span className="mt-0.5 block text-3xs text-muted-foreground/70">
            {item.timeLabel}
          </span>
        </span>
        <span className="mt-1 size-1.5 shrink-0 rounded-full bg-primary" />
      </button>
    </li>
  );
}

function CollabRow({
  item,
  onOpen,
}: {
  item: Extract<NotificationItem, { type: "collab" }>;
  onOpen: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-start gap-2 rounded-lg px-1.5 py-1.5 text-left transition hover:bg-foreground/[0.04]"
      >
        <MessageSquare className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs text-foreground">{item.text}</span>
          <span className="mt-0.5 block text-3xs text-muted-foreground/70">
            {item.timeLabel}
          </span>
        </span>
        {!item.read ? (
          <span className="mt-1 size-1.5 shrink-0 rounded-full bg-primary" />
        ) : null}
      </button>
    </li>
  );
}
