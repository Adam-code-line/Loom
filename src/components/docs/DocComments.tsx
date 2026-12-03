"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Loader2, MessageSquare, ScrollText, X } from "lucide-react";

import { resolveAnchor } from "@/lib/documents/comment-anchor";

import { MentionTextarea } from "./MentionTextarea";

/**
 * 块级评论流（团队协作方案 §5.1 / §十一-3，P1 批次②）。
 *
 * 取数在 `useDocComments` hook 里，由 `DocEditor` 持有——**面板与块旁侧的
 * 淡显行共用同一份数据**（一次 GET，两个消费面），发表/标解决后 reload 一起刷新。
 *
 * 锚点显示三态（§十一-1 定案的降级路径）：
 *   - 原位（seq 处 hash 相同）→ 可点击滚到那块；
 *   - 已移动（全文 hash 对位成功）→ 显示新位置，同样可滚；
 *   - 失配 → "原文已改"，降级成整篇评论的样式，**不再猜位置**。
 */

export interface CommentItem {
  id: string;
  body: string;
  authorId: string;
  author: string;
  /** 锚点三元组 + hint（旁注行展示位置线索，可空——旧评论没有）。 */
  anchor: { seq: number; kind: string; hash: string; hint?: string } | null;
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
  reload: () => Promise<void>;
}

/**
 * 评论数据源。`enabled=false`（无评论权，如分享页）时不发请求、恒为空。
 */
export function useDocComments(docId: string, enabled = true): DocCommentsData {
  const [items, setItems] = useState<CommentItem[]>([]);
  const [mentionOptions, setMentionOptions] = useState<Array<{ id: string; label: string }>>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!enabled) return;
    try {
      const res = await fetch(`/api/documents/${docId}/comments`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        comments: CommentItem[];
        mentionOptions: Array<{ id: string; label: string }>;
      };
      setItems(data.comments);
      setMentionOptions(data.mentionOptions);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "评论加载失败");
    } finally {
      setLoading(false);
    }
  }, [docId, enabled]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { items, mentionOptions, loading, error, setError, reload };
}

const KIND_LABELS: Record<string, string> = {
  markdown: "正文",
  chart: "图表",
  canvas: "画板",
  table: "表格",
  component: "组件",
  scene3d: "3D",
  game: "游戏",
};

function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

export function DocComments({
  docId,
  canEdit,
  canComment,
  spanKinds,
  currentHashes,
  draftAnchorSeq,
  onDraftAnchorConsumed,
  data,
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
  /** 从某块的「评论」按钮进来时预填的锚点 seq。 */
  draftAnchorSeq: number | null;
  onDraftAnchorConsumed: () => void;
  /** DocEditor 持有的数据源（与块旁淡显行共用）。 */
  data: DocCommentsData;
}) {
  const { items, mentionOptions, loading, error, setError, reload } = data;

  const [draft, setDraft] = useState("");
  const [mentions, setMentions] = useState<Set<string>>(new Set());
  const [anchorSeq, setAnchorSeq] = useState<number | null>(null);
  const [posting, setPosting] = useState(false);

  // 从块上的「评论」按钮进来：面板预填"锚定到第 N 块"。
  useEffect(() => {
    if (draftAnchorSeq !== null) {
      setAnchorSeq(draftAnchorSeq);
      onDraftAnchorConsumed();
    }
  }, [draftAnchorSeq, onDraftAnchorConsumed]);

  async function post() {
    const text = draft.trim();
    if (!text || posting) return;
    setPosting(true);
    setError(null);
    try {
      // 锚点三元组齐全才挂（当前 seq 位置的 kind+hash）；整篇评论 anchor=null。
      const anchor =
        anchorSeq !== null && spanKinds[anchorSeq] && currentHashes[anchorSeq]
          ? { seq: anchorSeq, kind: spanKinds[anchorSeq], hash: currentHashes[anchorSeq] }
          : null;
      const res = await fetch(`/api/documents/${docId}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          body: text,
          anchor,
          mentions: [...mentions],
        }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? `HTTP ${res.status}`);
      }
      setDraft("");
      setMentions(new Set());
      setAnchorSeq(null);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "评论发送失败");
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

  function scrollToSeq(seq: number) {
    const nodes = document.querySelectorAll("[data-doc-block]");
    nodes[seq]?.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  // 锚点对位（逐条算，memo 防内容每敲一个字重算全部）。
  const resolvedAnchors = useMemo(
    () =>
      items.map((item) => (item.anchor ? resolveAnchor(item.anchor, currentHashes) : null)),
    [items, currentHashes],
  );

  return (
    <section
      className="mt-4 rounded-xl border border-foreground/[0.08] bg-card/60 p-4 print:hidden"
      aria-label="文档评论"
    >
      <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <MessageSquare className="size-3 text-brand" />
        <span>评论</span>
        <span className="text-muted-foreground/70">
          {items.filter((c) => !c.resolved).length} 条未解决
        </span>
      </div>

      {/* 发表区：comment 档以上才有输入；view 是纯阅读。 */}
      {canComment ? (
        <div className="mt-2.5">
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
              anchorSeq !== null
                ? `评论第 ${anchorSeq + 1} 块…（@ 提及协作者，Ctrl+⏎ 发送）`
                : "评论这篇文档…（@ 提及协作者，Ctrl+⏎ 发送）"
            }
            className="w-full rounded-lg border border-foreground/12 bg-background/60 px-2.5 py-1.5 text-sm text-foreground outline-none transition focus:border-primary/60"
          />
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {anchorSeq !== null ? (
              <button
                type="button"
                onClick={() => setAnchorSeq(null)}
                title="取消锚定，发为整篇评论"
                className="inline-flex items-center gap-1 rounded-md border border-brand/40 bg-brand/10 px-2 py-0.5 text-[11px] text-foreground transition hover:border-brand/70"
              >
                <ScrollText className="size-3" />
                锚定到第 {anchorSeq + 1} 块
                <X className="size-3" />
              </button>
            ) : (
              <span className="text-[11px] text-muted-foreground">
                整篇评论（悬停正文可快捷锚定某段）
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
                      className={`rounded-full border px-2 py-0.5 text-[11px] transition ${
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
              className="ml-auto inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:cursor-wait disabled:opacity-50"
            >
              {posting ? <Loader2 className="size-3 animate-spin" /> : null}
              发送
            </button>
          </div>
        </div>
      ) : null}

      {error ? <p className="mt-2 text-[11px] text-destructive">{error}</p> : null}

      {/* 列表 */}
      {loading ? (
        <p className="mt-3 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Loader2 className="size-3 animate-spin" /> 加载中…
        </p>
      ) : items.length === 0 ? (
        <p className="mt-3 text-[11px] text-muted-foreground">还没有评论。</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {items.map((item, index) => {
            const ra = resolvedAnchors[index];
            return (
              <li
                key={item.id}
                className={`rounded-lg border px-2.5 py-2 text-xs leading-relaxed ${
                  item.resolved
                    ? "border-foreground/[0.06] bg-muted/30 text-muted-foreground"
                    : "border-foreground/[0.08] bg-card text-foreground"
                }`}
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium text-foreground/90">{item.author}</span>
                  <span className="text-[10px] text-muted-foreground">
                    {new Date(item.createdAt).toLocaleString()}
                  </span>
                  {item.anchor && ra && ra.status !== "lost" ? (
                    <button
                      type="button"
                      onClick={() => scrollToSeq(ra.seq)}
                      title={ra.status === "moved" ? "原文移动过，按内容对位到新位置" : "滚到这一块"}
                      className={`rounded border px-1.5 py-0.5 text-[10px] transition ${
                        ra.status === "moved"
                          ? "border-foreground/12 bg-muted/60 text-muted-foreground hover:text-foreground"
                          : "border-brand/30 bg-brand/10 text-foreground hover:border-brand/60"
                      }`}
                    >
                      第 {ra.seq + 1} 块
                      {ra.status === "moved" ? "（已移动）" : ` · ${kindLabel(item.anchor.kind)}`}
                    </button>
                  ) : item.anchor ? (
                    <span
                      className="rounded border border-foreground/12 bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                      title="锚定的块已改得对不上号，评论按整篇显示"
                    >
                      原文已改
                    </span>
                  ) : null}
                  {item.resolved ? (
                    <span className="rounded-full border border-foreground/12 bg-muted/60 px-1.5 py-0.5 text-[10px]">
                      已解决
                    </span>
                  ) : null}

                  {canEdit ? (
                    <button
                      type="button"
                      onClick={() => void toggleResolved(item)}
                      className="ml-auto text-[10px] text-muted-foreground transition hover:text-foreground"
                    >
                      {item.resolved ? "重新打开" : "标记解决"}
                    </button>
                  ) : null}
                </div>
                <p className="mt-1 whitespace-pre-wrap">{item.body}</p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
