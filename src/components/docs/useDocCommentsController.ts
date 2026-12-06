"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  buildAnchorPayload,
  resolveAnchor,
  type CommentAnchorDraft,
} from "@/lib/documents/comment-anchor";
import { useMediaQuery } from "@/lib/hooks/use-media-query";

import { useDocComments } from "./DocComments";

/** xl 右栏的用户手动开合偏好（localStorage）。 */
const RAIL_PREF_KEY = "loom:doc-comments:rail";

/** 块旁淡显行的一条（与 BlockNoteDocEditor 的 InlineItems 同构）。 */
export interface InlineCommentItem {
  id: string;
  author: string;
  body: string;
  moved: boolean;
  /** 展示位置线索（发表块归一化文本）：旁注行挂回这一块用。 */
  hint?: string;
  /** 旧锚点的 span 下标：只读面按块序号挂回；新块级锚点没有。 */
  seq?: number;
  /** 语义块类型（新锚点）/ span kind（旧锚点），只做兜底展示。 */
  kind?: string;
}

/**
 * 评论副作用控制器（从 DocEditor 抽出，行为不变）。
 *
 * 统一持有：面板开合与断点、xl 默认展开 / 用户偏好、评论数据源、块旁
 * 锚点映射、快捷发表通路。DocEditor 只消费返回值做布局与渲染。
 */
export function useDocCommentsController({
  docId,
  canViewComments,
  spanKinds,
  spanHashes,
  spanRaws,
}: {
  docId: string;
  canViewComments: boolean;
  /** 当前内容逐块类型（与 spanHashes / spanRaws 同序同源）。 */
  spanKinds: string[];
  spanHashes: string[];
  spanRaws: string[];
}) {
  /** 评论面板开关 + 发表时的锚点草稿（null = 整篇评论）。 */
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [draftAnchor, setDraftAnchor] = useState<CommentAnchorDraft | null>(null);

  /**
   * 是否为 xl（≥1280）。评论面板**按断点只挂载一套**：宽屏右栏、窄屏抽屉。
   * 之前两套同时挂载、抽屉靠 `xl:hidden` 藏内容，但 Radix 的遮罩不继承这个
   * 类——宽屏点评论只剩一层虚化，正文还被锁住（方案 §12.1）。
   */
  const isXl = useMediaQuery("(min-width: 1280px)");

  /** xl 右栏的用户开合偏好（null = 从未手动操作过，交给智能默认）。 */
  const [railPref, setRailPref] = useState<boolean | null>(null);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(RAIL_PREF_KEY);
      if (raw === "1") setRailPref(true);
      else if (raw === "0") setRailPref(false);
    } catch {
      // 隐私模式 / 存储禁用：按未表态处理，走智能默认。
    }
  }, []);

  const setCommentsOpenPersist = useCallback(
    (open: boolean) => {
      setCommentsOpen(open);
      if (!isXl) return;
      setRailPref(open);
      try {
        window.localStorage.setItem(RAIL_PREF_KEY, open ? "1" : "0");
      } catch {
        // 存不住只影响下次进入的默认值。
      }
    },
    [isXl],
  );

  const commentAnchor = useCallback(
    (draft: CommentAnchorDraft) => {
      setCommentsOpenPersist(true);
      setDraftAnchor(draft);
    },
    [setCommentsOpenPersist],
  );

  const commentBlock = useCallback(
    (seq: number | null) => commentAnchor({ seq }),
    [commentAnchor],
  );

  /** 面板消费掉预填锚点后回调置空（hooks 规矩：稳定引用）。 */
  const consumeDraftAnchor = useCallback(() => setDraftAnchor(null), []);

  // 评论数据源：面板与块旁淡显行共用（能看文档就能看评论，恒拉取）。
  const commentsData = useDocComments(docId, canViewComments);
  const unresolvedCount = commentsData.items.filter((c) => !c.resolved).length;
  const unreadCount = commentsData.unreadCount;

  /**
   * 打开评论栏即视作"看过"（C2）：刷新 / 新评论轮询进来都会触发，hook 内
   * 部 5s 节流，避免和 30s 轮询叠成双倍写请求。面板关闭时不推进游标——
   * 只浏览正文的用户不该被自动清掉未读徽标。
   */
  useEffect(() => {
    if (!commentsOpen || !canViewComments) return;
    void commentsData.markRead();
  }, [commentsOpen, canViewComments, commentsData.items, commentsData.markRead]);

  /**
   * xl 智能默认（§13.2）：用户没手动表态过、且加载完发现有未解决评论时，
   * 自动展开右栏。只自动一次——用户随后关掉会写偏好，下次不再弹。
   * 窄屏不自动弹，避免一进文档就被抽屉打断阅读。
   */
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (autoOpenedRef.current || !isXl || railPref !== null || commentsData.loading) return;
    autoOpenedRef.current = true;
    if (unresolvedCount > 0) setCommentsOpen(true);
  }, [isXl, railPref, commentsData.loading, unresolvedCount]);

  // 偏好恢复：从窄屏放大到 xl、或刷新后读到偏好，按偏好落位（仅 xl）。
  useEffect(() => {
    if (isXl && railPref !== null) setCommentsOpen(railPref);
  }, [isXl, railPref]);

  /**
   * 块旁快捷浮层的发表通路（§5.1）：锚点三元组在这里拼（面板 post 的
   * 同款规则），hint 是发表时悬停块的归一化文本（旁注行挂对段落用的
   * 展示线索，可空），发完刷新共享数据源——面板开着的话列表立刻出现。
   */
  /** 发表一条带锚点的评论（旧 seq 锚点 / 新块级锚点都由草稿统一拼装）。 */
  const postComment = useCallback(
    async (body: string, mentionIds: string[], draft: CommentAnchorDraft) => {
      const anchor = buildAnchorPayload(draft, { spanKinds, spanHashes, spanRaws });
      const res = await fetch(`/api/documents/${docId}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body, anchor, mentions: mentionIds }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? `HTTP ${res.status}`);
      }
      await commentsData.reload();
    },
    [docId, spanKinds, spanHashes, spanRaws, commentsData.reload],
  );

  /**
   * 块旁淡显行的数据源：未解决、且能对位的评论拍平成一条列表，交给两套
   * 渲染面各自按 `hint`（块归一化文本）挂回具体块——不再依赖 span 下标，
   * 新块级锚点与旧锚点走同一条通路（旧锚点多带 seq，只读面回退按序号挂）。
   */
  const inlineComments = useMemo(() => {
    const list: InlineCommentItem[] = [];
    if (!canViewComments) return list;
    for (const item of commentsData.items) {
      if (item.resolved || !item.anchor) continue;
      const anchor = item.anchor;
      if (typeof anchor.seq === "number") {
        const ra = resolveAnchor(anchor, spanHashes, spanRaws);
        if (ra.status === "lost") continue;
        list.push({
          id: item.id,
          author: item.author,
          body: item.body,
          moved: ra.status === "moved",
          hint: anchor.hint,
          seq: ra.seq,
          kind: anchor.kind,
        });
      } else {
        list.push({
          id: item.id,
          author: item.author,
          body: item.body,
          moved: false,
          hint: anchor.hint,
          kind: anchor.kind,
        });
      }
    }
    return list;
  }, [canViewComments, commentsData.items, spanHashes, spanRaws]);

  return {
    commentsOpen,
    draftAnchor,
    isXl,
    commentAnchor,
    commentBlock,
    consumeDraftAnchor,
    setCommentsOpenPersist,
    commentsData,
    unresolvedCount,
    unreadCount,
    postComment,
    inlineComments,
  };
}
