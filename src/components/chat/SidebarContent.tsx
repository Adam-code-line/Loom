"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FileText,
  FolderOpen,
  LayoutTemplate,
  ListTodo,
  Loader2,
  MessageSquare,
  Puzzle,
  Search,
  Trash2,
  X,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { formatRelativeTime, markdownToPlainText } from "@/lib/format";
import { artifactsKey, fetchArtifacts } from "@/lib/queries/artifacts";
import {
  conversationKey,
  conversationsKey,
  fetchConversations,
} from "@/lib/queries/conversation";
import type { ConversationSummary } from "@/lib/chat/types";
import type { Artifact } from "@/lib/artifacts/types";

/**
 * 侧边栏内容：导航入口 + 历史对话 + 最近工件。
 *
 * 这一层不关心自己被放在桌面的固定栏里还是移动的抽屉里（由 ChatSidebar 决定），
 * 只负责"取数 + 渲染"，因此两种形态共用同一份实现。
 *
 * 数据走客户端 fetch 而不是 RSC props：对话列表需要跟着"当前会话刚被保存"
 * 实时变化，而父组件 ChatPanel 是流式输出的主战场，不希望列表刷新牵动 RSC 重挂。
 */

/** 侧边栏里的固定导航：对话之外的几条主路径。 */
const NAV_ITEMS = [
  // 没有"新建工件"入口：工件只能从对话里收藏（对话中块上的「转工件」），
  // 空手建一个空仓库没有意义。文档同理：只能由回答定稿而来。
  { href: "/docs", label: "文档", icon: FileText },
  { href: "/tasks", label: "任务台", icon: ListTodo },
  { href: "/projects", label: "我的项目", icon: FolderOpen },
  { href: "/settings/extensions", label: "扩展管理", icon: Puzzle },
] as const;

/** 最近工件最多展示几条：够"回到刚才那页"，又不至于让侧边栏变成第二个项目页。 */
const RECENT_ARTIFACT_LIMIT = 5;

const DAY = 24 * 60 * 60 * 1000;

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

  /**
   * 列表走 Query，而不是自己 useState + fetch。
   *
   * 为什么必须这样：ChatPanel 靠 `key={conversationId}` 强制重挂（消息状态
   * 只在挂载时初始化，切换对话必须重挂才能读到新消息），侧边栏在它里面，
   * 于是**每次切换对话都被重挂一次**。自己 fetch 的话就是：每次重挂都
   * loading + 每次都发两个请求。走缓存之后重挂直接命中，既不等也不请求。
   *
   * 刷新时机改由"保存成功后 invalidate"驱动（见 use-conversation-sync）。
   */
  const conversationsQuery = useQuery({
    queryKey: conversationsKey(),
    queryFn: ({ signal }) => fetchConversations(signal),
  });
  // 工件是侧边栏的次要信息，取不到就当没有：不参与 loading / error 判定。
  const artifactsQuery = useQuery({
    queryKey: artifactsKey(),
    queryFn: ({ signal }) => fetchArtifacts(signal),
  });

  const conversations = conversationsQuery.data ?? [];
  const artifacts = (artifactsQuery.data ?? []).slice(0, RECENT_ARTIFACT_LIMIT);
  const loading = conversationsQuery.isPending;
  const error = conversationsQuery.error?.message ?? null;

  const [query, setQuery] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // 删除失败是"用户刚点的那个操作"的反馈，和列表取数的 error 不是一回事，
  // 单独存一份（后者现在来自 query 自身）。
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return conversations;
    return conversations.filter((item) =>
      `${item.title} ${item.preview} ${item.modelId}`
        .toLowerCase()
        .includes(keyword),
    );
  }, [conversations, query]);

  const groups = useMemo(() => groupByRecency(filtered), [filtered]);

  /**
   * 占位行该不该显示：会话已落库**并且**列表里已经有它，才撤掉。
   *
   * 判据是"列表里有没有当前会话"，不是"保存成功没有"——从保存成功到列表
   * 刷新完有几百毫秒，用后者会先撤掉占位、真实条目又还没到，中间空一帧，
   * 看起来像刚出现的对话又消失了。
   */
  const pendingVisible =
    pending !== null &&
    !(activeId !== null && conversations.some((item) => item.id === activeId));

  const onDelete = useCallback(
    async (item: ConversationSummary) => {
      if (!window.confirm(`删除对话「${item.title}」？该操作不可撤销。`)) return;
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
        // 列表让服务端重新给。invalidate 期间旧数据仍在（isPending 仍是
        // false），所以列表不会闪一下空白再填上。
        void queryClient.invalidateQueries({ queryKey: conversationsKey() });
        // 删的正是当前会话：跳回新对话，否则页面上的内容会"指向一条已消失的记录"。
        if (item.id === activeId) router.push("/c/new");
      } catch (e) {
        setDeleteError(e instanceof Error ? e.message : "删除失败，请稍后重试");
      } finally {
        setDeletingId(null);
      }
    },
    [activeId, router, queryClient],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 顶部：品牌 + 新对话 */}
      <div className="shrink-0 border-b border-foreground/[0.07] p-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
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
        <a
          href="/c/new"
          className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-foreground px-3 py-2 text-xs font-medium text-background transition hover:opacity-90"
        >
          <MessageSquare className="size-3.5" />
          新对话
        </a>
      </div>

      {/* 固定导航：对话之外的去处 */}
      <nav className="shrink-0 space-y-0.5 p-2">
        {NAV_ITEMS.map((item) => (
          <NavItem
            key={item.href}
            href={item.href}
            label={item.label}
            icon={item.icon}
            onNavigate={onNavigate}
          />
        ))}
      </nav>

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

        {deleteError ?? error ? (
          <p className="mx-2 mt-1 rounded-lg border border-destructive/30 bg-destructive/[0.04] px-2 py-1.5 text-[11px] text-destructive">
            {deleteError ?? error}
          </p>
        ) : null}

        {!loading && filtered.length === 0 && !pendingVisible ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">
            {query.trim() ? "没有匹配的对话" : "还没有历史对话"}
          </p>
        ) : null}

        {/* 占位行插在列表最上面：它就是"最新的一条"，只是还没落库。 */}
        {pendingVisible ? (
          <ul className="mt-1 space-y-0.5">
            <PendingRow pending={pending} />
          </ul>
        ) : null}

        {groups.map((group) => (
          <section key={group.label} className="mt-1">
            <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground/70">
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
                  onDelete={() => void onDelete(item)}
                />
              ))}
            </ul>
          </section>
        ))}

        {artifacts.length > 0 ? (
          <section className="mt-4 border-t border-foreground/[0.07] pt-3">
            <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground/70">
              最近工件
            </div>
            <ul className="space-y-0.5">
              {artifacts.map((artifact) => (
                <li key={artifact.id}>
                  <Link
                    href={`/workspace/${artifact.id}`}
                    onClick={onNavigate}
                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-muted-foreground transition hover:bg-muted/50 hover:text-foreground"
                  >
                    <LayoutTemplate className="size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">
                      {artifact.name || "未命名工件"}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            <Link
              href="/projects"
              onClick={onNavigate}
              className="mt-1 block px-2.5 py-1 text-[11px] text-muted-foreground transition hover:text-foreground"
            >
              查看全部 →
            </Link>
          </section>
        ) : null}
      </div>
    </div>
  );
}

function NavItem({
  href,
  label,
  icon: Icon,
  onNavigate,
}: {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-muted-foreground transition hover:bg-card hover:text-foreground"
    >
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{label}</span>
    </Link>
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
  return (
    <li
      className={cn(
        "group/item relative flex items-start gap-2 rounded-lg px-2.5 py-2 transition-colors",
        active ? "bg-card text-foreground shadow-panel" : "hover:bg-muted/50",
      )}
    >
      <MessageSquare
        className={cn(
          "mt-0.5 size-3.5 shrink-0",
          active ? "text-brand" : "text-muted-foreground",
        )}
      />

      {/* 只有文字区域是链接。右侧那一格归"时间 / 删除"独占，
          两个可点目标不重叠，标题和摘要也都不需要再为它让位。 */}
      <Link
        href={`/c/${item.id}`}
        onClick={onNavigate}
        title={item.title}
        className="min-w-0 flex-1"
      >
        <span className="block truncate text-xs font-medium">
          {item.title}
        </span>
        <span className="mt-0.5 block truncate text-[11px] font-normal text-muted-foreground">
          {item.preview
            ? markdownToPlainText(item.preview, 40)
            : `（还没有消息）· ${item.modelId}`}
        </span>
      </Link>

      {/* 时间与删除按钮叠在同一格里：平时显示时间，悬停淡出换成删除。
          这样一行里不用为两个元素各留一列，窄栏也不会被挤成两截。 */}
      <span className="relative block h-4 w-14 shrink-0">
        <span
          className={cn(
            "absolute right-0 top-0 max-w-[3.5rem] truncate text-right text-[10px] leading-4 text-muted-foreground/70 transition-opacity group-hover/item:opacity-0",
            deleting && "opacity-0",
          )}
        >
          {formatRelativeTime(item.updatedAt)}
        </span>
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
    <li className="flex items-start gap-2 rounded-lg bg-card px-2.5 py-2 text-foreground shadow-panel">
      <MessageSquare className="mt-0.5 size-3.5 shrink-0 text-brand" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-medium">
          {markdownToPlainText(pending.preview, 40) || "新对话"}
        </span>
        <span className="mt-0.5 flex items-center gap-1 text-[11px] font-normal text-muted-foreground">
          <Loader2 className="size-3 shrink-0 animate-spin" />
          {pending.saving ? "保存中…" : "生成中…"}
        </span>
      </span>
      {/* 与真实行对齐：右侧那一格平时是时间、悬停是删除。占位行两样都没有。 */}
      <span className="block h-4 w-14 shrink-0" />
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
