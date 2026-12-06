"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Check,
  CornerDownRight,
  Loader2,
  MapPin,
  MessageSquare,
  Pencil,
  RotateCcw,
  ScrollText,
  Trash2,
  X,
} from "lucide-react";

import {
  buildAnchorPayload,
  resolveAnchor,
  type CommentAnchorDraft,
} from "@/lib/documents/comment-anchor";
import { formatInitials, formatRelativeTime } from "@/lib/format";

import { scrollToBlock } from "./block-scroll";
import { MentionTextarea } from "./MentionTextarea";

/** 评论卡片右侧的图标动作：标题/aria 都写全，窄栏不占横向文字。 */
function IconAction({
  label,
  onClick,
  danger = false,
  children,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`rounded p-1 transition hover:bg-muted/70 ${
        danger ? "hover:text-destructive" : "hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

/**
 * 块级评论流（团队协作方案 §5.1 / §十一-3 + 文档编辑器优化方案 §五）。
 *
 * 取数在 `useDocComments` hook 里，由 `DocEditor` 持有——**面板 / 右侧旁注栏 /
 * 块旁淡显行共用同一份数据**（一次 GET，多个消费面），发表/标解决后 reload
 * 一起刷新。
 *
 * 锚点显示四态（§5.4 的降级路径）：
 *   - 原位（seq 处 hash 相同）→ 可点击滚到那块；
 *   - 引文命中（引文在别的块里唯一/近似唯一）→ 显示新位置，同样可滚；
 *   - 旧 hash 命中（全文找同 hash）→ 已移动；
 *   - 失配 → "原文已改"，降级成整篇评论，**不再猜位置**。
 *
 * 形态：桌面 xl 由 DocEditor 放进右侧常驻栏（variant="rail"），更窄的屏
 * 走右侧抽屉（variant="drawer"）；variant="panel" 保留为内联面板。
 */

export interface CommentItem {
  id: string;
  body: string;
  authorId: string;
  author: string;
  /** 锚点三元组 + hint + 引文锚点 v2 + 选区偏移 v3（旧评论没有新字段）。 */
  anchor: {
    /** 旧锚点（span 下标）；新块级锚点为 undefined。 */
    seq?: number;
    kind: string;
    hash: string;
    hint?: string;
    quote?: string;
    prefix?: string;
    suffix?: string;
    start?: number;
    end?: number;
  } | null;
  /** 回复线程：父评论 id（null = 顶层）。 */
  parentId: string | null;
  mentions: string[];
  resolved: boolean;
  createdAt: number;
  mine: boolean;
}

export interface DocCommentsData {
  items: CommentItem[];
  mentionOptions: Array<{ id: string; label: string }>;
  loading: boolean;
  error: string | null;
  setError: (message: string | null) => void;
  /** 别人在我上次看过之后新发的评论数（C2）。 */
  unreadCount: number;
  /** 标记已读（打开评论栏时调用，内部节流）。 */
  markRead: () => Promise<void>;
  reload: () => Promise<void>;
}

/**
 * 评论数据源。`enabled=false`（无评论权，如分享页）时不发请求、恒为空。
 *
 * 页面可见时 30s 轮询一次（§5.3）：评论是协作内容，别人回复后不刷新页面
 * 也应当看得到。`document.visibilityState` 隐藏时暂停，不浪费请求。
 */
export function useDocComments(docId: string, enabled = true): DocCommentsData {
  const [items, setItems] = useState<CommentItem[]>([]);
  const [mentionOptions, setMentionOptions] = useState<Array<{ id: string; label: string }>>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  /** 已读上报节流：面板开着时每次轮询都会触发，不能每次都打服务端。 */
  const lastMarkedRef = useRef(0);

  const reload = useCallback(async () => {
    if (!enabled) return;
    try {
      const res = await fetch(`/api/documents/${docId}/comments`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        comments: CommentItem[];
        mentionOptions: Array<{ id: string; label: string }>;
        unreadCount?: number;
      };
      setItems(data.comments);
      setMentionOptions(data.mentionOptions);
      setUnreadCount(data.unreadCount ?? 0);
      setError(null);
    } catch (e) {
      // Chrome/Firefox 的网络失败是 TypeError("Failed to fetch")，直接抛给
      // 用户既看不懂也帮不上忙；这里翻成人话，具体状态码仍保留。
      setError(
        e instanceof TypeError
          ? "网络异常，评论加载失败"
          : e instanceof Error
            ? e.message
            : "评论加载失败",
      );
    } finally {
      setLoading(false);
    }
  }, [docId, enabled]);

  /**
   * 标记已读（C2）：打开评论栏 / 栏内来了新评论时调用。
   *
   * 5s 节流：挂载 + 30s 轮询 + 评论列表引用变化都会触发，但"看到"的语义
   * 只要求大致的时间游标；每次都写库既没必要，也会和轮询叠成双倍请求。
   */
  const markRead = useCallback(async () => {
    if (!enabled) return;
    const now = Date.now();
    if (now - lastMarkedRef.current < 5_000) return;
    lastMarkedRef.current = now;
    try {
      const res = await fetch(`/api/documents/${docId}/comments/read`, { method: "POST" });
      if (res.ok) setUnreadCount(0);
    } catch {
      // 已读标记失败不打扰用户：下次打开/轮询还会再试，未读徽标稍后自然收敛。
    }
  }, [docId, enabled]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, 30_000);
    return () => clearInterval(timer);
  }, [enabled, reload]);

  return { items, mentionOptions, loading, error, setError, unreadCount, markRead, reload };
}

const KIND_LABELS: Record<string, string> = {
  markdown: "正文",
  // 块级锚点（方案 B）：评论挂到渲染块上，不再显示"第 N 块"。
  code: "代码块",
  paragraph: "一段文字",
  heading: "标题",
  list: "列表",
  quote: "引用",
  image: "图片",
  chart: "图表",
  canvas: "画板",
  table: "表格",
  component: "组件",
  scene3d: "3D",
  game: "游戏",
};

export function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

export function DocComments({
  docId,
  canEdit,
  canComment,
  spanKinds,
  currentHashes,
  spanRaws,
  draftAnchor,
  onDraftAnchorConsumed,
  data,
  variant = "panel",
  onClose,
  onLocate,
  embedded = false,
}: {
  docId: string;
  /** resolved 标记是 owner/edit 的权力（§5.1）。 */
  canEdit: boolean;
  /** 发评论是 comment 档及以上；view 只读评论流。 */
  canComment: boolean;
  /** 当前内容逐块类型（与 currentHashes 同序同源），发表时进锚点三元组。 */
  spanKinds: string[];
  /** 当前内容逐块 hash（与锚点创建同一来源），供失配判定。 */
  currentHashes: string[];
  /** 当前内容逐块原文：引文锚点 v2 的全文对位依据。 */
  spanRaws: string[];
  /** 从块按钮 / 选区评论进来时预填的锚点草稿（null = 整篇评论）。 */
  draftAnchor: CommentAnchorDraft | null;
  onDraftAnchorConsumed: () => void;
  /** DocEditor 持有的数据源（与块旁淡显行共用）。 */
  data: DocCommentsData;
  /** rail = xl 右侧常驻；drawer = 窄屏右侧抽屉；panel = 内联面板。 */
  variant?: "panel" | "rail" | "drawer";
  /** 关闭（抽屉 / 收起右栏）。 */
  onClose?: () => void;
  /** 点击评论/引文 → 滚到正文里的对应位置并高亮。 */
  onLocate?: (commentId: string) => void;
  /**
   * 嵌在 DocRail 的 tab 里：外层的卡片、标题行、关闭按钮都由 rail 提供，
   * 这里不再重复（否则右栏会出现"评论"两个标题）。
   */
  embedded?: boolean;
}) {
  const { items, mentionOptions, loading, error, setError, reload } = data;

  const [draft, setDraft] = useState("");
  const [mentions, setMentions] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<CommentAnchorDraft | null>(null);
  const [posting, setPosting] = useState(false);

  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [replyMentions, setReplyMentions] = useState<Set<string>>(new Set());

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);

  // 从块上的「评论」按钮 / 正文选区进来：面板预填锚点草稿。
  useEffect(() => {
    if (draftAnchor !== null) {
      setAnchor(draftAnchor);
      onDraftAnchorConsumed();
    }
  }, [draftAnchor, onDraftAnchorConsumed]);

  /**
   * 锚点双写：新评论同时带旧三元组与引文/前后文/选区偏移。
   *
   * 草稿带了选区（quote）就直接用——那是用户真正选中的那句话；只有块级
   * 入口（草稿只有 seq）时才退化成整块引文，行为与 v2 完全一致。
   */
  function buildAnchor(current: CommentAnchorDraft | null) {
    return buildAnchorPayload(current, {
      spanKinds,
      spanHashes: currentHashes,
      spanRaws,
    });
  }

  async function post() {
    const text = draft.trim();
    if (!text || posting) return;
    setPosting(true);
    setError(null);
    try {
      const res = await fetch(`/api/documents/${docId}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          body: text,
          anchor: buildAnchor(anchor),
          mentions: [...mentions],
        }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? `HTTP ${res.status}`);
      }
      setDraft("");
      setMentions(new Set());
      setAnchor(null);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "评论发送失败");
    } finally {
      setPosting(false);
    }
  }

  async function postReply(parent: CommentItem) {
    const text = replyDraft.trim();
    if (!text || posting) return;
    setPosting(true);
    setError(null);
    try {
      const res = await fetch(`/api/documents/${docId}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          body: text,
          anchor: null,
          parentId: parent.id,
          mentions: [...replyMentions],
        }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? `HTTP ${res.status}`);
      }
      setReplyTo(null);
      setReplyDraft("");
      setReplyMentions(new Set());
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "回复发送失败");
    } finally {
      setPosting(false);
    }
  }

  async function toggleResolved(item: CommentItem) {
    // 乐观更新；失败 reload 回 truth（数据源是共享的，块旁淡显也会跟着回）。
    const res = await fetch(`/api/documents/${docId}/comments/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resolved: !item.resolved }),
    });
    await reload();
    if (!res.ok) setError("状态更新失败");
  }

  async function saveEdit(item: CommentItem) {
    const text = editDraft.trim();
    if (!text) return;
    const res = await fetch(`/api/documents/${docId}/comments/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: text }),
    });
    if (!res.ok) {
      setError("编辑失败");
      return;
    }
    setEditingId(null);
    setEditDraft("");
    await reload();
  }

  async function remove(item: CommentItem) {
    const res = await fetch(`/api/documents/${docId}/comments/${item.id}`, {
      method: "DELETE",
    });
    setConfirmDeleteId(null);
    if (!res.ok) {
      setError("删除失败");
      return;
    }
    await reload();
  }

  // 锚点对位（逐条算，memo 防内容每敲一个字重算全部）；带引文锚点 v2。
  // 新块级锚点没有 span 下标，交给 DOM 层按引文定位，这里返回 null。
  const resolvedAnchors = useMemo(
    () =>
      items.map((item) =>
        item.anchor && typeof item.anchor.seq === "number"
          ? resolveAnchor(item.anchor, currentHashes, spanRaws)
          : null,
      ),
    [items, currentHashes, spanRaws],
  );

  /**
   * 线程分组：顶层按位置排序，回复挂在父评论下。
   * 父评论被删（级联应删）或数据异常时，孤儿回复按顶层显示，不吞内容。
   */
  const threads = useMemo(() => {
    const ids = new Set(items.map((item) => item.id));
    const tops = items.filter((item) => !item.parentId || !ids.has(item.parentId));
    const children = new Map<string, CommentItem[]>();
    for (const item of items) {
      if (!item.parentId || !ids.has(item.parentId)) continue;
      const bucket = children.get(item.parentId) ?? [];
      bucket.push(item);
      children.set(item.parentId, bucket);
    }
    const unresolved = tops.filter((item) => !item.resolved);
    const resolved = tops.filter((item) => item.resolved);
    return { tops, children, unresolved, resolved };
  }, [items]);

  function renderComment(item: CommentItem, index: number, isReply = false) {
    const ra = resolvedAnchors[index];
    const editing = editingId === item.id;
    return (
      <li
        key={item.id}
        className={`group rounded-xl border px-3 py-2.5 text-xs leading-relaxed transition ${
          item.resolved
            ? "border-foreground/[0.06] bg-muted/25 text-muted-foreground"
            : "border-foreground/[0.08] bg-card text-foreground hover:border-foreground/[0.14]"
        }`}
      >
        <div className="flex items-start gap-2">
          <span
            aria-hidden
            className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-brand/10 text-3xs font-semibold uppercase text-foreground/75"
          >
            {formatInitials(item.author)}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-start gap-1">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                  <span className="truncate text-xs font-medium text-foreground">{item.author}</span>
                  <span className="text-3xs text-muted-foreground">
                    {formatRelativeTime(item.createdAt)}
                  </span>
                  {item.resolved ? (
                    <span className="rounded-full border border-foreground/10 bg-muted/60 px-1.5 py-px text-3xs text-muted-foreground">
                      已解决
                    </span>
                  ) : null}
                </div>
              </div>

              <span className="flex shrink-0 items-center gap-0.5 text-muted-foreground">
                {canComment && !isReply ? (
                  <IconAction
                    label="回复"
                    onClick={() => {
                      setReplyTo(replyTo === item.id ? null : item.id);
                      setReplyDraft("");
                    }}
                  >
                    <CornerDownRight className="size-3.5" />
                  </IconAction>
                ) : null}
                {item.mine ? (
                  <>
                    <IconAction
                      label="编辑评论"
                      onClick={() => {
                        setEditingId(editing ? null : item.id);
                        setEditDraft(item.body);
                      }}
                    >
                      <Pencil className="size-3.5" />
                    </IconAction>
                    {confirmDeleteId === item.id ? (
                      <button
                        type="button"
                        onClick={() => void remove(item)}
                        className="rounded px-1 text-3xs text-destructive transition hover:opacity-80"
                      >
                        确认
                      </button>
                    ) : (
                      <IconAction
                        label="删除评论"
                        danger
                        onClick={() => setConfirmDeleteId(item.id)}
                      >
                        <Trash2 className="size-3.5" />
                      </IconAction>
                    )}
                  </>
                ) : null}
                {canEdit && !isReply ? (
                  <IconAction
                    label={item.resolved ? "重新打开" : "标记解决"}
                    onClick={() => void toggleResolved(item)}
                  >
                    {item.resolved ? (
                      <RotateCcw className="size-3.5" />
                    ) : (
                      <Check className="size-3.5" />
                    )}
                  </IconAction>
                ) : null}
              </span>
            </div>

        {!isReply && item.anchor ? (
          typeof item.anchor.seq === "number" ? (
            ra && ra.status !== "lost" ? (
              <button
                type="button"
                onClick={() => (onLocate ? onLocate(item.id) : scrollToBlock(ra.seq))}
                title={
                  item.anchor.quote
                    ? `引用：${item.anchor.quote}`
                    : ra.status === "moved"
                      ? "原文移动过，按内容对位到新位置"
                      : "滚到这一块"
                }
                className={`mt-1.5 inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-3xs transition ${
                  ra.status === "moved"
                    ? "border-foreground/12 bg-muted/60 text-muted-foreground hover:text-foreground"
                    : "border-brand/30 bg-brand/[0.07] text-foreground hover:border-brand/60"
                }`}
              >
                <MapPin className="size-2.5 shrink-0" />
                <span className="truncate">
                  第 {ra.seq + 1} 块 · {kindLabel(item.anchor.kind)}
                </span>
                {ra.status === "moved" ? (
                  <span className="shrink-0 text-muted-foreground/80">已移动</span>
                ) : null}
              </button>
            ) : (
              <span
                className="mt-1.5 inline-flex items-center rounded-md border border-foreground/12 bg-muted/60 px-1.5 py-0.5 text-3xs text-muted-foreground"
                title="锚定的块已改得对不上号，评论按整篇显示"
              >
                原文已改
              </span>
            )
          ) : (
            // 新块级锚点：只显示语义块类型，点击按引文/块指纹定位。
            <button
              type="button"
              onClick={() => onLocate?.(item.id)}
              disabled={!onLocate}
              title="定位到这块"
              className="mt-1.5 inline-flex max-w-full items-center gap-1 rounded-md border border-brand/30 bg-brand/[0.07] px-1.5 py-0.5 text-3xs text-foreground transition hover:border-brand/60 disabled:cursor-default"
            >
              <MapPin className="size-2.5 shrink-0" />
              <span className="truncate">{kindLabel(item.anchor.kind)}</span>
            </button>
          )
        ) : null}

        {/* 引用片段：引文锚点 v2/v3 的可读位置线索（旧评论没有）。点击回正文。 */}
        {!isReply && item.anchor?.quote ? (
          <button
            type="button"
            onClick={() => (onLocate ? onLocate(item.id) : scrollToBlock(ra?.status === "lost" ? 0 : ra?.seq ?? 0))}
            title="定位到被评论的原文"
            className="mt-1.5 flex w-full items-start gap-1.5 rounded-md border-l-2 border-brand/45 bg-brand/[0.04] px-2 py-1 text-left text-3xs leading-snug text-muted-foreground transition hover:bg-brand/[0.08] hover:text-foreground"
          >
            <ScrollText className="mt-0.5 size-2.5 shrink-0 text-brand/70" />
            <span className="line-clamp-2 break-words">「{item.anchor.quote}」</span>
          </button>
        ) : null}

        {editing ? (
          <div className="mt-1.5">
            <textarea
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              rows={2}
              className="w-full rounded-lg border border-foreground/12 bg-background/60 px-2 py-1.5 text-sm text-foreground outline-none transition focus:border-primary/60"
            />
            <div className="mt-1 flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setEditingId(null)}
                className="text-3xs text-muted-foreground transition hover:text-foreground"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void saveEdit(item)}
                disabled={!editDraft.trim()}
                className="rounded border border-foreground/12 px-1.5 py-0.5 text-3xs text-foreground transition hover:border-foreground/25 disabled:opacity-50"
              >
                保存
              </button>
            </div>
          </div>
        ) : (
          <p className="mt-1 whitespace-pre-wrap">{item.body}</p>
        )}

        {/* @ 提及 chip：mentions 是结构化 userId（表单选人），这里只做展示。 */}
        {item.mentions.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {item.mentions.map((id) => {
              const label = mentionOptions.find((o) => o.id === id)?.label;
              return label ? (
                <span
                  key={id}
                  className="rounded-full border border-brand/25 bg-brand/[0.08] px-1.5 py-0.5 text-3xs text-foreground"
                >
                  @{label}
                </span>
              ) : null;
            })}
          </div>
        ) : null}

        {/* 回复线程 */}
        {(threads.children.get(item.id) ?? []).length > 0 ? (
          <ul className="mt-2 space-y-1.5 border-l border-foreground/[0.08] pl-2.5">
            {(threads.children.get(item.id) ?? []).map((reply) => {
              const replyIndex = items.findIndex((candidate) => candidate.id === reply.id);
              return renderComment(reply, replyIndex, true);
            })}
          </ul>
        ) : null}

        {replyTo === item.id ? (
          <div className="mt-2 rounded-lg border border-foreground/12 bg-background/40 p-2">
            <div className="flex items-center gap-1 text-3xs text-muted-foreground">
              <CornerDownRight className="size-3" />
              回复 {item.author}
            </div>
            <MentionTextarea
              value={replyDraft}
              onChange={setReplyDraft}
              mentionOptions={mentionOptions}
              onMentionAdd={(id) => setReplyMentions((set) => new Set(set).add(id))}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") void postReply(item);
                if (e.key === "Escape") setReplyTo(null);
              }}
              autoFocus
              rows={2}
              placeholder="回复…（Ctrl+⏎ 发送）"
              className="mt-1 w-full rounded-md border border-foreground/12 bg-background/60 px-2 py-1.5 text-sm text-foreground outline-none transition focus:border-primary/60"
            />
            <div className="mt-1 flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setReplyTo(null)}
                className="text-3xs text-muted-foreground transition hover:text-foreground"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void postReply(item)}
                disabled={posting || !replyDraft.trim()}
                className="inline-flex items-center gap-1 rounded border border-foreground/12 px-1.5 py-0.5 text-3xs font-medium text-foreground transition hover:border-foreground/25 disabled:cursor-wait disabled:opacity-50"
              >
                {posting ? <Loader2 className="size-2.5 animate-spin" /> : null}
                回复
              </button>
            </div>
          </div>
        ) : null}
          </div>
        </div>
      </li>
    );
  }

  const indexOf = (item: CommentItem) => items.findIndex((candidate) => candidate.id === item.id);

  const containerClass = embedded
    ? // 嵌在 DocRail 里：评论/大纲共用 rail 定高，评论面板自己撑满剩余高度。
      variant === "panel"
      ? ""
      : "flex h-full min-h-0 flex-col"
    : variant === "panel"
      ? "mt-4 rounded-xl border border-foreground/[0.08] bg-card/60 p-4 print:hidden"
      : "flex h-full min-h-0 flex-col rounded-xl border border-foreground/[0.08] bg-card/60 print:hidden";

  /** 当前草稿是否锚定（旧 span 下标或新块级锚点）；整篇评论为 false。 */
  const anchored = anchor ? anchor.seq !== null || Boolean(anchor.blockKind) : false;

  /** 发表区：comment 档以上才有输入；view 是纯阅读。 */
  const composer = canComment ? (
    <div>
            <MentionTextarea
              value={draft}
              onChange={setDraft}
              mentionOptions={mentionOptions}
              onMentionAdd={(id) => setMentions((set) => new Set(set).add(id))}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") void post();
              }}
              rows={2}
              placeholder={
                anchored
                  ? anchor?.quote
                    ? "评论选中的这句话…（@ 提及协作者，Ctrl+⏎ 发送）"
                    : "评论这一段…（@ 提及协作者，Ctrl+⏎ 发送）"
                  : "评论这篇文档…（@ 提及协作者，Ctrl+⏎ 发送）"
              }
              className="w-full rounded-lg border border-foreground/12 bg-background/60 px-2.5 py-1.5 text-sm text-foreground outline-none transition focus:border-primary/60"
            />
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {anchored && anchor ? (
                <button
                  type="button"
                  onClick={() => setAnchor(null)}
                  title="取消锚定，发为整篇评论"
                  className="inline-flex max-w-full items-center gap-1 rounded-md border border-brand/40 bg-brand/10 px-2 py-0.5 text-2xs text-foreground transition hover:border-brand/70"
                >
                  <ScrollText className="size-3 shrink-0" />
                  {anchor.quote ? (
                    <>
                      <span className="shrink-0">
                        {anchor.seq !== null
                          ? `第 ${anchor.seq + 1} 块`
                          : kindLabel(anchor.blockKind ?? "")}
                      </span>
                      <span className="min-w-0 truncate text-muted-foreground">
                        「{anchor.quote}」
                      </span>
                    </>
                  ) : (
                    <span>
                      {anchor.seq !== null
                        ? `锚定到第 ${anchor.seq + 1} 块`
                        : `锚定到${kindLabel(anchor.blockKind ?? "")}`}
                    </span>
                  )}
                  <X className="size-3 shrink-0" />
                </button>
              ) : (
                <span className="text-2xs text-muted-foreground">
                  整篇评论（选中正文可直接评论该句）
                </span>
              )}

              {/* @ 提及的已选通知对象（可见化）：正文里打 @ 也能加进来，
                  pill 供快速增删与确认将通知谁——候选 = owner + 授权对象。 */}
              {mentionOptions.length > 0 ? (
                <span className="flex flex-wrap items-center gap-1">
                  {mentionOptions.map((u) => {
                    const picked = mentions.has(u.id);
                    return (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() =>
                          setMentions((set) => {
                            const next = new Set(set);
                            if (next.has(u.id)) next.delete(u.id);
                            else next.add(u.id);
                            return next;
                          })
                        }
                        title={picked ? "取消提及" : `提及 ${u.label}`}
                        className={`rounded-full border px-2 py-0.5 text-2xs transition ${
                          picked
                            ? "border-brand/60 bg-brand/15 text-foreground"
                            : "border-foreground/12 bg-card text-muted-foreground hover:border-foreground/30 hover:text-foreground"
                        }`}
                      >
                        {picked ? <Check className="mr-0.5 inline size-3" /> : null}
                        {u.label}
                      </button>
                    );
                  })}
                </span>
              ) : null}

              <button
                type="button"
                onClick={() => void post()}
                disabled={posting || !draft.trim()}
                className="ml-auto inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:cursor-wait disabled:opacity-50"
              >
                {posting ? <Loader2 className="size-3 animate-spin" /> : null}
                发送
              </button>
            </div>
    </div>
  ) : null;

  const list = (
    <>
      {error ? (
        <div className="mt-2 flex items-center gap-2 rounded-md border border-destructive/25 bg-destructive/[0.05] px-2 py-1.5 text-2xs text-destructive">
          <span className="min-w-0 flex-1 truncate">{error}</span>
          <button
            type="button"
            onClick={() => void reload()}
            className="shrink-0 underline underline-offset-2 transition hover:opacity-80"
          >
            重试
          </button>
        </div>
      ) : null}

      {/* 列表 */}
      {loading ? (
        <p className="mt-4 flex items-center gap-1.5 text-2xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" /> 加载中…
        </p>
      ) : items.length === 0 ? (
        <div className="mt-12 flex flex-col items-center gap-2 px-4 text-center">
          <span className="flex size-10 items-center justify-center rounded-full bg-muted/50">
            <MessageSquare className="size-4 text-muted-foreground/60" />
          </span>
          <p className="text-2xs font-medium text-foreground/80">还没有评论</p>
          <p className="text-3xs leading-relaxed text-muted-foreground">
            选中某一句，或把鼠标移到段落旁点评论图标；也可以直接发表整篇评论
          </p>
        </div>
      ) : (
        <>
          <ul className="mt-1 space-y-2">
            {threads.unresolved.map((item) => renderComment(item, indexOf(item)))}
          </ul>
          {threads.unresolved.length === 0 ? (
            <p className="mt-4 text-2xs text-muted-foreground">没有未解决的评论。</p>
          ) : null}

          {threads.resolved.length > 0 ? (
            <div className="mt-3 border-t border-foreground/[0.06] pt-2">
              <button
                type="button"
                onClick={() => setShowResolved((v) => !v)}
                aria-expanded={showResolved}
                className="text-2xs text-muted-foreground transition hover:text-foreground"
              >
                已解决 {threads.resolved.length} 条 · {showResolved ? "收起" : "展开"}
              </button>
              {showResolved ? (
                <ul className="mt-2 space-y-2 opacity-80">
                  {threads.resolved.map((item) => renderComment(item, indexOf(item)))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </>
  );

  return (
    <section className={containerClass} aria-label="文档评论">
      {embedded ? null : (
        <div className="flex items-center gap-2 text-2xs text-muted-foreground">
          <MessageSquare className="size-3 text-brand" />
          <span>评论</span>
          <span className="text-muted-foreground/70">
            {items.filter((c) => !c.resolved).length} 条未解决
          </span>
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭评论"
              className="ml-auto rounded p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>
      )}

      {/* 侧栏（rail / drawer）统一为"列表自己滚 + 发表区吸底"：
          长列表里找发送按钮是移动端最常见的挫败点，输入区永远可达。 */}
      {variant === "drawer" || variant === "rail" ? (
        <>
          <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-2 pt-3">{list}</div>
          {composer ? (
            <div className="shrink-0 border-t border-foreground/[0.08] bg-card/95 px-3 pb-3 pt-2 backdrop-blur">
              {composer}
            </div>
          ) : null}
        </>
      ) : (
        <div className={embedded ? "" : "mt-2"}>
          {composer}
          {list}
        </div>
      )}
    </section>
  );
}
