"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";

/**
 * 通知铃铛（团队协作方案 §5.2，P1 批次③）。
 *
 * 第一版口径（§5.2 定案）：未读徽标 + 列表 + 跳转。不做 websocket，
 * TanStack Query 60s 轮询；已读时机在**关闭面板时**统一标——打开期间
 * 未读行如实高亮（红点 + 字重 + 底色），"点开即读"会让状态不可见。
 * 项点击 → 跳到对应文档页；邮件摘要是批次④（防抖）。
 */

interface ActivityItem {
  id: string;
  type: "shared" | "revoke" | "comment" | "edit" | "mention" | "resolve" | "agent";
  documentId: string;
  actor: string;
  docTitle: string;
  payload: Record<string, unknown>;
  read: boolean;
  createdAt: number;
}

/** 动作 → 人话（列表行第一行）。 */
function typeLabel(item: ActivityItem): string {
  const where = `《${item.docTitle}》`;
  switch (item.type) {
    case "shared":
      return `${item.actor} 把 ${where} 共享给了你`;
    case "revoke":
      return `${item.actor} 撤回了你对 ${where} 的访问`;
    case "comment":
      return `${item.actor} 评论了 ${where}`;
    case "mention":
      return `${item.actor} 在 ${where} 的评论里提到了你`;
    case "edit":
      return `${item.actor} 编辑了 ${where}`;
    case "resolve":
      return `${item.actor} 处理了你在 ${where} 的评论`;
    case "agent":
      return `${item.actor} 的 Agent 在 ${where} 留下了建议`;
  }
}

const TYPE_STYLES: Record<ActivityItem["type"], string> = {
  shared: "text-brand",
  revoke: "text-destructive",
  comment: "text-foreground/80",
  mention: "text-brand",
  edit: "text-foreground/80",
  resolve: "text-muted-foreground",
  agent: "text-brand",
};

export function ActivityBell() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const { data } = useQuery({
    queryKey: ["activities"],
    queryFn: async (): Promise<{ unreadCount: number; activities: ActivityItem[] }> => {
      const res = await fetch("/api/activities");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    // 60s 轮询（§5.2 定案）；页面不可见时暂停——后台标签页没必要打 API。
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    staleTime: 30_000,
  });

  // 已读时机：**关闭面板时**才统一标已读——打开的瞬间就标掉的话，未读
  // 圆点/高亮你永远看不见（等于没有已读未读状态）。打开期间列表如实
  // 展示哪些没读过，关上那刻才"看过了"。失败静默（下次轮询徽标会回来）。
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return; // 初次挂载不算"关上"
    wasOpen.current = false;
    void (async () => {
      try {
        await fetch("/api/activities", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ markAllRead: true }),
        });
        void queryClient.invalidateQueries({ queryKey: ["activities"] });
      } catch {
        /* 网络失败不打断浏览 */
      }
    })();
  }, [open, queryClient]);

  // 点外面收起（和 DocShare/DocMoreMenu 的遮罩菜单同一个交互）。
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const unread = data?.unreadCount ?? 0;
  const items = data?.activities ?? [];

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="协作动态"
        aria-expanded={open}
        aria-label={unread > 0 ? `协作动态，${unread} 条未读` : "协作动态"}
        className="relative inline-flex size-8 items-center justify-center rounded-md border border-foreground/12 bg-card text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground"
      >
        <Bell className="size-4" />
        {unread > 0 ? (
          <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-brand px-1 text-center text-[10px] font-medium leading-4 text-white">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </button>

      {open ? (
        <div className="absolute right-0 top-10 z-50 w-80 rounded-xl border border-foreground/[0.08] bg-card p-2 shadow-panel">
          <p className="px-2 py-1 text-[11px] font-medium text-muted-foreground">协作动态</p>
          {items.length === 0 ? (
            <p className="px-2 py-3 text-[11px] text-muted-foreground">还没有动态。</p>
          ) : (
            <ul className="max-h-80 overflow-y-auto">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      router.push(`/docs/${item.documentId}`);
                    }}
                    className={`block w-full rounded-lg px-2 py-1.5 text-left transition hover:bg-foreground/[0.04] ${
                      // 未读行：淡品牌底色，和已读拉开一个层级（关闭面板时才消）。
                      item.read ? "" : "bg-brand/[0.06]"
                    }`}
                  >
                    {/* 未读的行：左侧红点 + 字重加重；已读的整个弱化。 */}
                    <span className="flex items-start gap-1.5 text-[11px] leading-relaxed">
                      <span
                        aria-hidden
                        className={`mt-1.5 size-1.5 shrink-0 rounded-full ${
                          item.read ? "bg-transparent" : "bg-brand"
                        }`}
                      />
                      <span
                        className={
                          item.read
                            ? "text-muted-foreground"
                            : `font-medium ${TYPE_STYLES[item.type]}`
                        }
                      >
                        {typeLabel(item)}
                      </span>
                    </span>
                    <span className="ml-3 block text-[10px] text-muted-foreground/70">
                      {new Date(item.createdAt).toLocaleString()}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
