"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Loader2,
  MessageSquare,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { taskStatusDotClass } from "@/components/tasks/task-status-visual";
import { taskKindIcon } from "@/components/tasks/task-kind-visual";
import { isInFlightTaskStatus, taskStatusMeta } from "@/lib/agent/task-status";
import { isAutoModel } from "@/lib/chat/model-option";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { formatRelativeTime, markdownToPlainText } from "@/lib/format";
import {
  conversationKey,
  conversationsKey,
  conversationsRootKey,
  fetchConversations,
} from "@/lib/queries/conversation";
import type {
  ConversationKindFilter,
  ConversationSummary,
} from "@/lib/chat/types";

/**
 * 侧边栏内容：新对话入口 + 会话类型筛选 + 历史会话。
 *
 * 这一层不关心自己被放在桌面的固定栏里还是移动的抽屉里（由 ChatSidebar 决定），
 * 只负责"取数 + 渲染"，因此两种形态共用同一份实现。
 *
 * 数据走客户端 fetch 而不是 RSC props：对话列表需要跟着"当前会话刚被保存"
 * 实时变化，而父级 ChatWorkspace 在 `/c` layout 常驻，列表刷新不应牵动 RSC 重挂。
 *
 * 任务对话分流（P1）：顶部「全部 / 对话 / 任务」按服务端 `?kind=` 筛选；
 * 任务会话行用任务类型图标 + 状态点，运行中置顶一组、有提案待签收时显示数量。
 * 有运行中任务时会话列表按 5s 轮询刷新（后台标签页由 Query 默认暂停）。
 *
 * 跨页导航（文档/工作台/扩展）已收进左轨（P4 织机壳），这里不再重复。
 */

const DAY = 24 * 60 * 60 * 1000;
const RUNNING_POLL_MS = 5000;

const FILTERS: ReadonlyArray<{ value: ConversationKindFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "chat", label: "对话" },
  { value: "task", label: "任务" },
];

/**
 * 列表顶部的占位条目。
 *
 * 新对话的第一条消息发出后，服务端要等这轮回复结束才建会话（接口是"整批
 * 消息 + 会话一起落库"，见 use-conversation-sync）。在那之前侧边栏什么都不
 * 显示，用户会以为"发是发出去了，但这轮对话好像没被记住"。
 *
 * 所以先插一条**客户端的假行**：它长得像一条对话，带 loading 指示，不可点
 * （服务端还没有它，点了无处可去）。等真实条目进列表，它自动让位。
 */
export type PendingConversation = {
  /** 预览文字（首条用户消息），由侧边栏自己截断。 */
  preview: string;
  /** 模型已回复完、正在落库——占位行据此换文案。 */
  saving: boolean;
};

export function SidebarContent({
  activeId = null,
  pending = null,
  onNavigate,
  onClose,
}: {
  /** 当前打开的会话 id，用于高亮。 */
  activeId?: string | null;
  /** 列表顶部的占位条目；null 表示没有正在发起的新对话。 */
  pending?: PendingConversation | null;
  /** 点击链接后调用；移动抽屉用它来关闭自己。 */
  onNavigate?: () => void;
  /** 显示关闭按钮时（仅移动端抽屉）的回调。 */
  onClose?: () => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<ConversationKindFilter>("all");

  /**
   * 列表走 Query，而不是自己 useState + fetch。
   *
   * 为什么走 Query：侧栏现在挂在 `/c` layout 常驻，但对话保存后要能实时
   * 看到新条目（invalidate 驱动），且从别的页面回到对话页时应命中缓存、
   * 不重新 loading。自己 useState + fetch 做不到这套共享缓存。
   *
   * 刷新时机改由"保存成功后 invalidate"驱动（见 use-conversation-sync）；
   * 另加一个条件轮询：列表里有运行中的任务时 5s 刷新一次状态。
   */
  const conversationsQuery = useQuery({
    queryKey: conversationsKey(filter),
    queryFn: ({ signal }) => fetchConversations(filter, signal),
    refetchInterval: (query) =>
      (query.state.data?.conversations ?? []).some(
        (item) => item.task !== null && isInFlightTaskStatus(item.task.status),
      )
        ? RUNNING_POLL_MS
        : false,
  });

  const conversations = conversationsQuery.data?.conversations ?? [];
  const truncated = conversationsQuery.data?.truncated ?? false;
  const loading = conversationsQuery.isPending;
  const error = conversationsQuery.error?.message ?? null;

  const [query, setQuery] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // 待确认删除的行（AlertDialog 受控打开）；失败反馈走 toast，
  // 与列表取数的 error（内联展示）分开。
  const [pendingDelete, setPendingDelete] = useState<ConversationSummary | null>(null);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return conversations;
    return conversations.filter((item) =>
      // Auto 是"默认模型"的哨兵，不是可搜的模型名——带上它会让所有会话都被
      // "auto" 这个关键词命中。
      `${item.title} ${item.preview} ${isAutoModel(item) ? "" : item.modelId}`
        .toLowerCase()
        .includes(keyword),
    );
  }, [conversations, query]);

  // 运行中的任务会话单独成组置顶，其余仍按最近活跃分组（同一信息不重复出现）。
  const runningItems = useMemo(
    () =>
      filtered.filter(
        (item) => item.task !== null && isInFlightTaskStatus(item.task.status),
      ),
    [filtered],
  );
  const restItems = useMemo(
    () =>
      filtered.filter(
        (item) => !(item.task !== null && isInFlightTaskStatus(item.task.status)),
      ),
    [filtered],
  );
  const groups = useMemo(() => groupByRecency(restItems), [restItems]);

  /**
   * 占位行该不该显示：会话已落库**并且**列表里已经有它，才撤掉。
   *
   * 判据是"列表里有没有当前会话"，不是"保存成功没有"——从保存成功到列表
   * 刷新完有几百毫秒，用后者会先撤掉占位、真实条目又还没到，中间空一帧，
   * 看起来像刚出现的对话又消失了。
   *
   * 任务筛选下不显示：新对话落库前还不知道会不会分到任务组，等真实条目出现。
   */
  const pendingVisible =
    pending !== null &&
    filter !== "task" &&
    !(activeId !== null && conversations.some((item) => item.id === activeId));

  const onDelete = useCallback(
    async (item: ConversationSummary) => {
      setDeletingId(item.id);
      try {
        const res = await fetch(`/api/conversations/${item.id}`, {
          method: "DELETE",
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }
        // 缓存里这条也要删掉：否则浏览器后退、或侧边栏还没刷新的瞬间点进去，
        // 会命中缓存并显示一段已经不存在的对话。
        queryClient.removeQueries({ queryKey: conversationKey(item.id) });
        // 列表让服务端重新给（三种筛选一起失效）。invalidate 期间旧数据仍在
        // （isPending 仍是 false），所以列表不会闪一下空白再填上。
        void queryClient.invalidateQueries({ queryKey: conversationsRootKey });
        // 删的正是当前会话：跳回新对话，否则页面上的内容会"指向一条已消失的记录"。
        if (item.id === activeId) router.push("/c/new");
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "删除失败，请稍后重试");
      } finally {
        setDeletingId(null);
      }
    },
    [activeId, router, queryClient],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 顶部：品牌 + 新对话 + 会话类型筛选 */}
      <div className="shrink-0 border-b border-foreground/[0.07] p-3">
        <div className="flex items-center justify-between">
          <span className="text-2xs font-medium uppercase tracking-wider text-muted-foreground">
            Loom
          </span>
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              title="关闭侧边栏"
              className="rounded-md p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
            >
              <span className="sr-only">关闭侧边栏</span>
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>

        {/* 走原生 <a> 而不是 Link：新建对话必须拿到一张干净的白纸。
            若用户此刻已经在 /c/new（含"已 replaceState 成真实 id"的情况），
            软导航不会重挂 ChatPanel，上一段对话的消息会留在屏幕上。 */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- 有意走原生 <a> 强制重挂 ChatPanel（见上） */}
        <a
          href="/c/new"
          className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-foreground px-3 py-2 text-xs font-medium text-background transition hover:opacity-90"
        >
          <MessageSquare className="size-3.5" />
          新对话
        </a>

        {/* 会话类型筛选（P1）：全部 / 对话 / 任务 */}
        <div
          className="mt-2 grid grid-cols-3 gap-0.5 rounded-lg bg-muted/40 p-0.5"
          role="group"
          aria-label="筛选会话类型"
        >
          {FILTERS.map((item) => {
            const active = filter === item.value;
            return (
              <button
                key={item.value}
                type="button"
                onClick={() => setFilter(item.value)}
                aria-pressed={active}
                className={cn(
                  "rounded-md px-1 py-1 text-3xs font-medium transition-colors",
                  active
                    ? "bg-card text-foreground shadow-panel"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 搜索：历史一多，靠滚不如靠筛 */}
      <div className="relative shrink-0 px-3 pb-2">
        <Search className="pointer-events-none absolute left-5 top-3.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索历史对话"
          className="w-full rounded-lg border border-foreground/12 bg-background/60 py-1.5 pl-7 pr-2 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60"
        />
      </div>

      {/* 列表区 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {loading && conversations.length === 0 ? (
          <p className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            加载中…
          </p>
        ) : null}

        {error ? (
          <p className="mx-2 mt-1 rounded-lg border border-destructive/30 bg-destructive/[0.04] px-2 py-1.5 text-2xs text-destructive">
            {error}
          </p>
        ) : null}

        {!loading && filtered.length === 0 && !pendingVisible ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">
            {query.trim()
              ? "没有匹配的对话"
              : filter === "task"
                ? "还没有任务对话"
                : "还没有历史对话"}
          </p>
        ) : null}

        {/* 占位行插在列表最上面：它就是"最新的一条"，只是还没落库。 */}
        {pendingVisible ? (
          <ul className="mt-1 space-y-0.5">
            <PendingRow pending={pending} />
          </ul>
        ) : null}

        {/* 运行中任务置顶一组 */}
        {runningItems.length > 0 ? (
          <section className="mt-1">
            <div className="flex items-center gap-1.5 px-2 py-1 text-3xs font-medium tracking-wider text-brand">
              <Loader2 className="size-2.5 animate-spin" aria-hidden />
              进行中
            </div>
            <ul className="space-y-0.5">
              {runningItems.map((item) => (
                <ConversationRow
                  key={item.id}
                  item={item}
                  active={item.id === activeId}
                  deleting={deletingId === item.id}
                  onNavigate={onNavigate}
                  onDelete={() => setPendingDelete(item)}
                />
              ))}
            </ul>
          </section>
        ) : null}

        {groups.map((group) => (
          <section key={group.label} className="mt-1">
            <div className="px-2 py-1 text-3xs uppercase tracking-wider text-muted-foreground/70">
              {group.label}
            </div>
            <ul className="space-y-0.5">
              {group.items.map((item) => (
                <ConversationRow
                  key={item.id}
                  item={item}
                  active={item.id === activeId}
                  deleting={deletingId === item.id}
                  onNavigate={onNavigate}
                  onDelete={() => setPendingDelete(item)}
                />
              ))}
            </ul>
          </section>
        ))}

        {truncated ? (
          <p className="px-2 pt-2 text-3xs text-muted-foreground/70">
            仅显示最近会话，更早的未列出
          </p>
        ) : null}
      </div>

      {/* 删除确认（替代 window.confirm）：显式选按钮，不因点空白而"看起来取消了"。 */}
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => {
          if (!next) setPendingDelete(null);
        }}
        title={pendingDelete ? `删除对话「${pendingDelete.title}」？` : "删除对话？"}
        description="该操作不可撤销，对话与其消息记录都会删除。"
        confirmLabel="删除"
        destructive
        onConfirm={async () => {
          if (pendingDelete) await onDelete(pendingDelete);
          setPendingDelete(null);
        }}
      />
    </div>
  );
}

function ConversationRow({
  item,
  active,
  deleting,
  onNavigate,
  onDelete,
}: {
  item: ConversationSummary;
  active: boolean;
  deleting: boolean;
  onNavigate?: () => void;
  onDelete: () => void;
}) {
  const task = item.task;
  const isTask = item.kind === "task";
  const Icon = isTask ? taskKindIcon(task?.kind) : MessageSquare;
  const inFlight = task !== null && isInFlightTaskStatus(task.status);
  const pendingProposals =
    task && task.status === "awaiting_review" ? task.pendingProposals : 0;
  const statusLabel = task ? taskStatusMeta(task.status).label : null;

  // 右槽内容：运行中 / 待签收数量优先于时间；悬停时统一让位给删除按钮。
  const slotClass = cn(
    "absolute inset-y-0 right-0 flex max-w-full items-center justify-end gap-1 truncate text-right text-3xs leading-4 transition-opacity",
    deleting ? "opacity-0" : "group-hover/item:opacity-0",
  );

  return (
    <li
      className={cn(
        "group/item relative flex items-center gap-2 rounded-lg px-2.5 py-2 transition-colors",
        active ? "bg-card text-foreground shadow-panel" : "hover:bg-muted/50",
      )}
    >
      <span className="relative shrink-0">
        <Icon
          className={cn(
            "size-3.5",
            active ? "text-brand" : "text-muted-foreground",
          )}
          aria-hidden
        />
        {isTask && task ? (
          <span
            className={cn(
              "absolute -bottom-0.5 -right-0.5 size-1.5 rounded-full ring-2",
              active ? "ring-card" : "ring-background",
              taskStatusDotClass(task.status),
            )}
            aria-hidden
          />
        ) : null}
        {statusLabel ? <span className="sr-only">{statusLabel}</span> : null}
      </span>

      {/* 单行：标题 + 时间 / 状态 / 删除。摘要不进列表——历史一多，两行文本会把
          侧栏撑成一面"文字墙"；要看预览点进去即可。 */}
      <Link
        href={`/c/${item.id}`}
        onClick={onNavigate}
        title={statusLabel ? `${item.title} · ${statusLabel}` : item.title}
        className="min-w-0 flex-1"
      >
        <span className="block truncate text-xs font-medium">
          {item.title}
        </span>
      </Link>

      {/* 状态 / 时间与删除按钮叠在同一格里：平时显示状态或时间，悬停淡出换成删除。
          这样一行里不用为多个元素各留一列，窄栏也不会被挤成两截。 */}
      <span className="relative block h-4 w-14 shrink-0">
        {inFlight ? (
          <span className={cn(slotClass, "text-brand")}>
            <Loader2 className="size-2.5 shrink-0 animate-spin" aria-hidden />
            运行中
          </span>
        ) : pendingProposals > 0 ? (
          <span className={cn(slotClass, "font-medium text-warning")}>
            待签收 {pendingProposals}
          </span>
        ) : (
          <span className={cn(slotClass, "text-muted-foreground/70")}>
            {formatRelativeTime(item.updatedAt)}
          </span>
        )}
        <button
          type="button"
          onClick={onDelete}
          disabled={deleting}
          title="删除这段对话"
          className={cn(
            // pointer-events-none：触屏上没有 hover，隐藏时也不该被误点到。
            "absolute -top-0.5 right-0 rounded-md p-1 text-muted-foreground opacity-0 transition hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 group-hover/item:pointer-events-auto group-hover/item:opacity-100 disabled:cursor-wait",
            "pointer-events-none",
            deleting && "opacity-100",
          )}
        >
          {deleting ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <Trash2 className="size-3" />
          )}
        </button>
      </span>
    </li>
  );
}

/**
 * 占位行：长得像一条对话，但没有链接、右边是转圈。
 *
 * 高亮样式和真实行一致（它确实是当前对话），只是不可点——服务端还没有这条
 * 记录，点了也无处可去。
 */
function PendingRow({ pending }: { pending: PendingConversation }) {
  return (
    <li className="flex items-center gap-2 rounded-lg bg-card px-2.5 py-2 text-foreground shadow-panel">
      <MessageSquare className="size-3.5 shrink-0 text-brand" />
      <span className="min-w-0 flex-1 truncate text-xs font-medium">
        {markdownToPlainText(pending.preview, 40) || "新对话"}
      </span>
      <span className="flex shrink-0 items-center gap-1 text-2xs font-normal text-muted-foreground">
        <Loader2 className="size-3 shrink-0 animate-spin" />
        {pending.saving ? "保存中…" : "生成中…"}
      </span>
    </li>
  );
}

/**
 * 按"最近活跃"把会话分成几段。
 *
 * 用本地日历天而不是"24 小时前"切分：用户心里的"昨天"是日期翻了一页，
 * 而不是过去了 24 小时——晚上 11 点开的会话，凌晨 1 点看应该已经归到"昨天"。
 */
function groupByRecency(list: ConversationSummary[]) {
  const now = new Date();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();

  const buckets: Array<{ label: string; items: ConversationSummary[] }> = [
    { label: "今天", items: [] },
    { label: "昨天", items: [] },
    { label: "最近 7 天", items: [] },
    { label: "更早", items: [] },
  ];

  for (const item of list) {
    if (item.updatedAt >= startOfToday) buckets[0].items.push(item);
    else if (item.updatedAt >= startOfToday - DAY) buckets[1].items.push(item);
    else if (item.updatedAt >= startOfToday - 7 * DAY) buckets[2].items.push(item);
    else buckets[3].items.push(item);
  }

  return buckets.filter((bucket) => bucket.items.length > 0);
}
