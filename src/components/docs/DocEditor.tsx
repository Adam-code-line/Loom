"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import dynamic from "next/dynamic";
import { AlertTriangle, Check, ChevronDown, Code2, Loader2, MessageSquare, Redo2, Undo2 } from "lucide-react";

import { BlockContextProvider, type BlockContextValue } from "@/components/render/block-context";
import { patchBlockContent } from "@/lib/chat/block-patch";
import { parseBlocks, scanBlockSpans } from "@/lib/chat/blocks-parser";
import {
  blockHash,
  contextForAnchor,
  excerptForAnchor,
  resolveAnchor,
} from "@/lib/documents/comment-anchor";
import { DocHistory } from "@/lib/documents/doc-history";
import { useMediaQuery } from "@/lib/hooks/use-media-query";
import { mascotSend } from "@/lib/mascot/store";

import { Dialog, DialogContent } from "@/components/ui/dialog";

import { DocComments, useDocComments } from "./DocComments";
import {
  deleteBlock,
  insertBlockAfter,
  insertableBlocks,
  moveBlockTo,
  type InsertableBlock,
} from "@/lib/documents/serialize";

import { DocBlock } from "./DocBlock";
import { DocHistory as DocHistoryPanel } from "./DocHistory";
import { MarkdownSourceEditor } from "./MarkdownSourceEditor";
import { useDocumentEditor } from "./useDocumentEditor";

/**
 * BlockNote 编辑面（P2 主路径）：next/dynamic + ssr:false 惰性加载，
 * BlockNote 的编辑包体（TipTap/ProseMirror/remark）只进编辑态 chunk，
 * 不进首屏（three 分包先例，方案 §7.4 的 300KB 预算红线）。
 */
const BlockNoteDocEditor = dynamic(
  () => import("./BlockNoteDocEditor").then((m) => m.BlockNoteDocEditor),
  {
    ssr: false,
    loading: () => (
      // 与编辑面同款"沉浸式"占位：无卡片壳，只留一个轻指示。
      <div className="mt-4 flex min-h-[200px] items-center justify-center">
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
      </div>
    ),
  },
);

/**
 * xl 右栏的用户手动开合偏好（localStorage）。只在 xl 下写入——窄屏抽屉的
 * 临时开合不该把桌面右栏永久关掉。
 */
const RAIL_PREF_KEY = "loom:doc-comments:rail";

/**
 * 文档正文的**写**视图（P1）。
 *
 * 三种编辑都在这里汇合，但走的是两条不同的路径——这一点很关键：
 *
 *   1. 块内改内容 / 属性 → `patchBlockContent`：只替换那一段原文，**不碰排版**，
 *      未知字段（模型后来加的）也保留。对话里的就地编辑用的是同一个函数。
 *   2. 增 / 删 / 移块 → `serialize`：把每一块的原文切片按新顺序拼回去。
 *      这条路会规整块间空行（`sliceBlocks` 的 trim），块内部一个字符不动。
 *   3. 手写正文 → 直接改整份 content（源码模式）。它同时是"块渲染不出来时的出口"：
 *      坏围栏在这里能看见、能修。
 *
 * 没有富文本编辑器：内容就是 markdown，块只是它的视图。这条边界守住，
 * "导出成 md"和"模型读写"才不需要第二套适配（方案 §4.1）。
 *
 * ## 撤销/重做（编辑器升级方案 P0，docs/文档编辑器升级方案.md §5）
 *
 * 所有**结构操作**（删块/插块/移块/面板保存/进入源码）都先经 `commit()`：
 * 操作前的 content 快照进 `DocHistory` 栈，Cmd+Z 走栈恢复再走既有防抖保存。
 * 文本框内的连续输入不进栈——那是编辑器内核自己的 undo（源码模式里 CodeMirror 管）。
 * 旧的"删块 5 秒撤销条"随之退役：真 undo 没有时限。
 */
export function DocEditor({
  docId,
  initialContent,
  initialUpdatedAt,
  readOnly = false,
  canComment = false,
  canViewComments = false,
  linkTargets,
}: {
  docId: string;
  initialContent: string;
  initialUpdatedAt: number;
  /**
   * [[ 双链补全候选（P3）：owner 库的标题清单（已由页面剔除只读场景）。
   * 不传 = 补全关闭；传了则源码模式里输入 [[ 弹候选。
   */
  /**
   * 只读（团队协作 P0 收敛）：view/comment 接收者没有 edit 档，服务端
   * PATCH 会 404——写入口（插入菜单 / 源码模式 / 块操作条 / 就地编辑）
   * 全部不渲染，块退化为纯阅读视图；版本抽屉（view 可读）保留。
   */
  readOnly?: boolean;
  /** 评论能力（§5.1）：comment 档及以上——能发、能锚定到块。 */
  canComment?: boolean;
  /** 能打开评论流（§5.1：view 档可读不可写）——可见文档恒 true。 */
  canViewComments?: boolean;
  linkTargets?: Array<{ id: string; title: string }>;
}) {
  const {
    content,
    status,
    error,
    updatedAt,
    conflictDoc,
    update,
    reset,
    takeServer,
    overwrite,
    flush,
    savedAt,
    peerSavedAt,
    dirty,
  } = useDocumentEditor({ docId, initialContent, initialUpdatedAt });

  // 409 冲突 / 保存失败时让鲁姆"断丝"（方案 §3.1）。自动保存成功不发事件：
  // 400ms 防抖下它会跟着每次敲击闪烁，太吵。
  useEffect(() => {
    if (status === "conflict") mascotSend("CONFLICT");
    if (status === "error") mascotSend("STREAM_ERROR");
  }, [status]);

  // ---- 撤销栈（P0）：结构操作前快照，Cmd+Z 回退。----
  const historyRef = useRef<DocHistory | null>(null);
  if (!historyRef.current) historyRef.current = new DocHistory();
  /** canUndo/canRedo 是 getter，tick 触发重渲染让按钮状态跟上。 */
  const [, setHistoryTick] = useState(0);
  const bumpHistory = useCallback(() => setHistoryTick((t) => t + 1), []);
  const history = historyRef.current;

  /** 结构操作的统一入口：操作前快照 → 走既有 update（防抖保存照旧）。 */
  function commit(next: string, source: string) {
    history.push(content, source);
    bumpHistory();
    update(next);
  }

  function runUndo() {
    const back = history.undo(content);
    if (back === null) return;
    bumpHistory();
    update(back);
  }

  function runRedo() {
    const forward = history.redo(content);
    if (forward === null) return;
    bumpHistory();
    update(forward);
  }

  // 撤销/重做/Ctrl+S 的键盘层。焦点在输入框（表单/源码）里时不拦 Cmd+Z：
  // 文本 undo 是编辑器内核的领地；Cmd+S 全局生效（保存永远受欢迎）。
  //
  // handler 存 ref、effect 只挂一次：此前 effect 没有依赖数组，每次渲染
  // （输入一个字就一次）都解绑再绑 window keydown，长文输入时是可见的
  // 主线程抖动源。
  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});

  const [sourceMode, setSourceMode] = useState(false);
  const conflictDocRef = useRef(conflictDoc);
  conflictDocRef.current = conflictDoc;

  keyHandlerRef.current = (event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey)) return;
    const key = event.key.toLowerCase();
    if (key === "s") {
      // 冲突态不代发保存（重发必然再 409），由冲突三选接管。
      event.preventDefault();
      if (!conflictDocRef.current) flush();
      return;
    }
    if (key !== "z") return;
    const el = document.activeElement as HTMLElement | null;
    if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) {
      return;
    }
    event.preventDefault();
    if (event.shiftKey) runRedo();
    else runUndo();
  };

  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandlerRef.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  /** 进入源码模式算一次结构操作（整篇提交的起点），操作前快照。 */
  function toggleSourceMode() {
    if (!sourceMode) {
      history.push(content, "source");
      bumpHistory();
    }
    setSourceMode((v) => !v);
  }

  /** 刚插入的块：描边 + 滚过去，回答"插到哪了"。 */
  const [flashIndex, setFlashIndex] = useState<number | null>(null);
  /** 插入围栏块后要自动打开面板的块（markdown 不自动开：合并后位置不确定）。 */
  const [autoEditIndex, setAutoEditIndex] = useState<number | null>(null);
  /**
   * 插入是"写 content → 重新解析"两步，新块的下标要等 `blocks` 重算才知道。
   * 这里存一份待办，在下一次 `blocks` 变化时结算，避免猜 id。
   */
  const pendingInsertRef = useRef<{ afterId: string; prevCount: number; wantEdit: boolean } | null>(
    null,
  );

  function removeBlock(blockId: string) {
    commit(deleteBlock(content, blockId), "delete");
  }

  const blocks = useMemo(() => parseBlocks(content, { messageId: docId }), [content, docId]);

  // 评论锚点的"当前序列"（团队协作 §5.1）：与块解析同源（scanBlockSpans），
  // hash 只在内容真正变化时重算。面板的失配判定和发表的锚点三元组都用它。
  // spanRaws 给 BlockNote 编辑面的悬停快捷评论做"块 → span"对位。
  const { spanKinds, spanHashes, spanRaws } = useMemo(() => {
    const spans = scanBlockSpans(content);
    return {
      spanKinds: spans.map((s) => s.kind),
      spanHashes: spans.map((s) => blockHash(s.raw)),
      spanRaws: spans.map((s) => s.raw),
    };
  }, [content]);

  /** 评论面板开关 + "从第 N 块进面板"的预填锚点（null = 整篇评论）。 */
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [draftAnchorSeq, setDraftAnchorSeq] = useState<number | null>(null);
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

  const commentBlock = useCallback(
    (seq: number | null) => {
      setCommentsOpenPersist(true);
      setDraftAnchorSeq(seq);
    },
    [setCommentsOpenPersist],
  );

  /** 面板消费掉预填锚点后回调置空（hooks 规矩：稳定引用，不进条件渲染）。 */
  const consumeDraftAnchor = useCallback(() => setDraftAnchorSeq(null), []);

  // 评论数据源：面板与块旁淡显行共用（能看文档就能看评论，恒拉取）。
  const commentsData = useDocComments(docId, canViewComments);
  const unresolvedCount = commentsData.items.filter((c) => !c.resolved).length;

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
  const postQuickComment = useCallback(
    async (body: string, mentionIds: string[], seq: number | null, hint?: string) => {
      const raw = seq !== null ? spanRaws[seq] : undefined;
      const quote = raw ? excerptForAnchor(raw) : undefined;
      const context = raw && quote ? contextForAnchor(raw, quote) : {};
      const anchor =
        seq !== null && spanKinds[seq] && spanHashes[seq]
          ? {
              seq,
              kind: spanKinds[seq],
              hash: spanHashes[seq],
              hint,
              ...(quote ? { quote } : {}),
              ...context,
            }
          : null;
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
   * 块旁淡显行（§5.1 的"旁注"形态）：未解决、锚定到块、且对位成功（located /
   * moved）的评论按 seq 分组，附带锚点的 hint（挂对段落用的线索，可空）；
   * 失配的与已解决的不上块旁（面板里有全量）。
   */
  const inlineBySeq = useMemo(() => {
    const map = new Map<
      number,
      Array<{ id: string; author: string; body: string; moved: boolean; hint?: string }>
    >();
    if (!canViewComments) return map;
    for (const item of commentsData.items) {
      if (item.resolved || !item.anchor) continue;
      const ra = resolveAnchor(item.anchor, spanHashes, spanRaws);
      if (ra.status === "lost") continue;
      const list = map.get(ra.seq) ?? [];
      list.push({
        id: item.id,
        author: item.author,
        body: item.body,
        moved: ra.status === "moved",
        hint: item.anchor.hint,
      });
      // list 组装完必须写回 map——之前漏了这行，淡显行永远是空的
      // （面板能看到评论、块旁永远没有，就是这里断的）。
      map.set(ra.seq, list);
    }
    return map;
  }, [canViewComments, commentsData.items, spanHashes, spanRaws]);

  function insertBelow(blockId: string, entry: InsertableBlock) {
    pendingInsertRef.current = {
      afterId: blockId,
      prevCount: blocks.length,
      // 插在 markdown 段后面时两段会被解析成一个块（markdown 段没有独立身份），
      // 那种情况下自动开面板反而会打开"下一块"，所以只给围栏块自动开。
      wantEdit: entry.kind !== "markdown",
    };
    commit(insertBlockAfter(content, blockId, entry.markdown), "insert");
  }

  useEffect(() => {
    const pending = pendingInsertRef.current;
    if (!pending) return;
    pendingInsertRef.current = null;

    const index = blocks.findIndex((block) => block.id === pending.afterId);
    const grew = blocks.length > pending.prevCount;
    const target = grew
      ? Math.min((index >= 0 ? index : blocks.length - 1) + 1, blocks.length - 1)
      : Math.max(index, 0);

    setFlashIndex(target);
    if (pending.wantEdit && grew) setAutoEditIndex(target);

    const timer = setTimeout(() => setFlashIndex(null), 1800);
    return () => clearTimeout(timer);
  }, [blocks]);

  const handleAutoEditHandled = useCallback(() => setAutoEditIndex(null), []);

  const context = useMemo<BlockContextValue>(
    () => ({
      // 文档里没有对话可追问：点击图表 → 什么也不发生（决策 #5）。
      ask: () => {},
      canAsk: false,
      // 只读视角（view/comment 接收者）：图表/表格不给就地编辑入口。
      canPatch: !readOnly,
      // 文档页看到的都是已定稿内容，不做流式尾段降级。
      streaming: false,
      // 文档页同样可建立世界会话，但与环境隔离（surface 前缀进存储键，
      // 与对话页互不串——世界块方案 §四）。
      surface: "document",
      patch: (blockId, props) => {
        const block = blocks.find((item) => item.id === blockId);
        if (!block) return;
        commit(patchBlockContent(content, block, props), "patch");
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [blocks, content, update, readOnly],
  );

  // ---- 拖拽排序（P1 §6.2）：handle 拖起 → 经过块算落点线 → drop 逐格移动。----
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ index: number; before: boolean } | null>(null);

  function handleDragOver(event: DragEvent<HTMLDivElement>, index: number) {
    if (!draggingId) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const before = event.clientY < rect.top + rect.height / 2;
    setDropAt((prev) =>
      prev && prev.index === index && prev.before === before ? prev : { index, before },
    );
  }

  function handleDrop(index: number) {
    const id = draggingId;
    setDraggingId(null);
    setDropAt(null);
    if (!id) return;
    const from = blocks.findIndex((b) => b.id === id);
    if (from < 0) return;
    const target = dropAt ? (dropAt.before ? dropAt.index : dropAt.index + 1) : index;
    const next = moveBlockTo(content, id, target);
    if (next === content) return;
    commit(next, "drag");
  }

  /** `/` 命令候选（P1 §6.1）：与插入菜单同一数据源，语义统一。 */
  const slashItems = useMemo(() => (readOnly ? undefined : insertableBlocks()), [readOnly]);

  // 多标签页预警（P0 §5.3）：听到对端保存就轻提示几秒。
  const [peerNote, setPeerNote] = useState(false);
  useEffect(() => {
    if (peerSavedAt === null) return;
    setPeerNote(true);
    const timer = setTimeout(() => setPeerNote(false), 6000);
    return () => clearTimeout(timer);
  }, [peerSavedAt]);

  const canUndo = !sourceMode && history.canUndo;
  const canRedo = !sourceMode && history.canRedo;

  return (
    <div>
      {/* 保存进度线（P0 §5.3）：自动保存是亚秒级动作，做假百分比没意义，
          一段光带滑动表达"在保存"即可；指示器文案负责"存到哪了"。 */}
      {status === "saving" ? (
        <div
          aria-hidden
          className="mb-2 h-0.5 overflow-hidden rounded-full bg-foreground/[0.08]"
        >
          <div className="saving-bar h-full w-1/3 rounded-full bg-brand/60" />
        </div>
      ) : null}

      {/* 编辑区 + 评论旁注栏：xl 且展开时才两栏（评论常驻右侧），更窄的屏
          评论走抽屉。断点只挂载一套（isXl 判别），不靠 CSS 藏内容。 */}
      <div
        className={
          isXl && commentsOpen
            ? "xl:grid xl:grid-cols-[minmax(0,1fr)_17.5rem] xl:items-start xl:gap-6"
            : ""
        }
      >
        <div className="min-w-0">
      {/* 工具条：左边是"加东西"，右边是"存到哪了"；滚动长文时吸顶。 */}
      <div className="bar-surface sticky top-14 z-30 -mx-1 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-foreground/[0.07] px-2 py-1.5 print:hidden">
        {/* 只读视角没有写入口：插入菜单与源码模式都不出现（历史/保存态保留，
            版本抽屉 view 档可读）。 */}
        {!readOnly ? (
          <div className="flex items-center gap-1.5">
            {/* 撤销/重做（P0）：只服务源码模式路径——BlockNote 主路径的
                Cmd+Z 由它自己的 undo 管（双层撤销会互相打架）。 */}
            {sourceMode ? (
              <>
                <button
                  type="button"
                  onClick={runUndo}
                  disabled={!canUndo}
                  title="撤销（Cmd/Ctrl+Z）"
                  aria-label="撤销"
                  className="inline-flex size-7 items-center justify-center rounded-md border border-foreground/12 bg-card text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <Undo2 className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={runRedo}
                  disabled={!canRedo}
                  title="重做（Cmd/Ctrl+Shift+Z）"
                  aria-label="重做"
                  className="inline-flex size-7 items-center justify-center rounded-md border border-foreground/12 bg-card text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <Redo2 className="size-3.5" />
                </button>
              </>
            ) : null}
            {/* BlockNote 主路径不再挂「插入块」：它只能追加到文末、语义重复，
                且它的 appendBlock → content 改写会触发外部同步回环。正文里
                输入 / （中文菜单）在光标位置插入，才是原生且正确的入口。 */}

            {/* 源码模式收进"更多"（方案 §9 拍板：定位是修复出口，
                不与主编辑路径并排抢注意力）。 */}
            <SourceModeMenu
              active={sourceMode}
              onToggle={toggleSourceMode}
              blocksCount={blocks.length}
            />
          </div>
        ) : null}

        <div className="flex items-center gap-3">
          {/* 评论开关：能看文档就能看评论流（view 只读）；「与我共享」接收者
              虽然 readOnly，面板是旁注不是写动作，不撞权限。未解决计数做
              徽标——不点开面板也知道有讨论在进行。 */}
          {canViewComments ? (
            <button
              type="button"
              onClick={() => setCommentsOpenPersist(!commentsOpen)}
              title="块级评论"
              aria-expanded={commentsOpen}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-2xs font-medium transition ${
                commentsOpen
                  ? "border-brand/50 bg-brand/10 text-foreground"
                  : "border-foreground/12 bg-card text-muted-foreground shadow-panel hover:border-foreground/25 hover:text-foreground"
              }`}
            >
              <MessageSquare className="size-3" />
              评论
              {unresolvedCount > 0 ? (
                <span className="rounded-full bg-brand/15 px-1.5 text-3xs text-foreground">
                  {unresolvedCount}
                </span>
              ) : null}
            </button>
          ) : null}
          {/* 块数（视觉对齐 B 档）：常驻像调试信息，收进「更多」菜单。 */}
          <DocHistoryPanel
            docId={docId}
            content={content}
            updatedAt={updatedAt}
            dirty={dirty}
            onRestored={(doc) => {
              // 恢复也进撤销栈：手滑恢复错版本能一键退回。
              history.push(content, "restore");
              bumpHistory();
              reset(doc.content, doc.updatedAt);
            }}
          />
          {/* 保存态固定槽位：状态在 idle 时也占位，避免按钮行随文案增减跳动。 */}
          <span className="inline-flex min-w-16 justify-end">
            <SaveIndicator
              status={status}
              error={error}
              conflict={Boolean(conflictDoc)}
              savedAt={savedAt}
            />
          </span>
        </div>
      </div>

      {/* 多标签页预警（P0 §5.3）：在 409 冲突发生**之前**把"有别人在改"说出来。 */}
      {peerNote && !conflictDoc ? (
        <div className="mt-3 rounded-lg border border-brand/30 bg-brand/[0.06] px-3 py-2 text-xs text-foreground">
          另一个标签页刚保存过这篇文档。继续编辑的话，保存时会先让你选择「以服务端为准」或「用我的覆盖」。
        </div>
      ) : null}

      {conflictDoc ? (
        <div className="mt-3 rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-xs leading-relaxed text-foreground">
          <span className="inline-flex items-center gap-1 font-medium">
            <AlertTriangle className="size-3.5 text-destructive" />
            这份文档在别处改过了
          </span>
          <span className="ml-1 text-muted-foreground">
            你的改动还在，但直接保存会覆盖掉另一处的版本。先选一个：
          </span>
          <span className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={takeServer}
              className="rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-foreground shadow-panel transition hover:border-foreground/25 hover:border-foreground/25"
            >
              以服务端为准
            </button>
            <button
              type="button"
              onClick={overwrite}
              className="rounded-md border border-destructive/30 px-2 py-1 text-2xs font-medium text-destructive transition hover:bg-destructive/10"
            >
              用我的覆盖
            </button>
          </span>
        </div>
      ) : null}

      {sourceMode ? (
        <div>
          <MarkdownSourceEditor
            value={content}
            onChange={update}
            linkTargets={linkTargets?.filter((t) => t.id !== docId)}
            slashItems={slashItems}
          />
          <p className="mt-2 text-2xs leading-relaxed text-muted-foreground">
            改的是事实来源：围栏写坏了不会被清洗，预览里会退化成源码文本（和对话里的降级行为一致）。
            Tab / Shift+Tab 缩进，Ctrl/⌘+F 查找。行首输入 <b className="text-foreground">/</b>{" "}
            弹插入块菜单；输入 [[{" "}
            会弹出双链候选（链接到库里的其它文档，保存后对方页面的「链入此页」能看到本文档）。
          </p>
        </div>
      ) : !readOnly ? (
        // P2 主编辑路径：BlockNote（slash / 拖拽 handle / 格式工具条 / 表格 UX）。
        // 空文档也给编辑器（空段落直接打字），不需要空态占位。
        <BlockNoteDocEditor
          content={content}
          onChange={update}
          linkTargets={linkTargets?.filter((t) => t.id !== docId)}
          canComment={canComment}
          spanRaws={spanRaws}
          mentionOptions={commentsData.mentionOptions}
          postComment={postQuickComment}
          inlineComments={inlineBySeq}
          onOpenComments={() => commentBlock(null)}
        />
      ) : blocks.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-dashed border-foreground/15 p-8 text-center">
          <p className="text-sm text-muted-foreground">这份文档还没有内容。</p>
        </div>
      ) : (
        <BlockContextProvider value={context}>
          <div className="mt-4 space-y-3">
            {blocks.map((block, index) => (
              <DocBlock
                key={block.id}
                block={block}
                readOnly={readOnly}
                canComment={canComment}
                onComment={canComment ? () => commentBlock(index) : undefined}
                inlineComments={inlineBySeq.get(index)}
                onOpenComments={canComment ? () => commentBlock(index) : undefined}
                onDelete={() => removeBlock(block.id)}
                onPatch={(blockId, props) => {
                  const target = blocks.find((item) => item.id === blockId);
                  if (!target) return;
                  commit(patchBlockContent(content, target, props), "patch");
                }}
                onInsertBelow={(entry) => insertBelow(block.id, entry)}
                flash={flashIndex === index}
                autoEdit={autoEditIndex === index}
                onAutoEditHandled={handleAutoEditHandled}
                dragging={draggingId === block.id}
                dropLine={
                  dropAt && dropAt.index === index
                    ? dropAt.before
                      ? "top"
                      : "bottom"
                    : null
                }
                onDragStartBlock={readOnly ? undefined : () => setDraggingId(block.id)}
                onDragEndBlock={handleDragEnd}
                onDragOverBlock={readOnly ? undefined : (event) => handleDragOver(event, index)}
                onDropOnBlock={readOnly ? undefined : () => handleDrop(index)}
              />
            ))}
          </div>
        </BlockContextProvider>
      )}
        </div>

        {/* xl 常驻右侧旁注栏（仅宽屏且展开时挂载）。滚动容器与拉手分开：
            拉手绝对定位在栏左缘，若和内容共用 overflow-y-auto 会被裁掉。 */}
        {isXl && commentsOpen && canViewComments ? (
          <aside aria-label="文档评论旁注栏" className="relative hidden xl:block print:hidden">
            {/* 展开态的拉手：吸附在右栏左缘，点一下收起（§13.1）。 */}
            <button
              type="button"
              onClick={() => setCommentsOpenPersist(false)}
              aria-expanded
              aria-label="收起评论栏"
              title="收起评论栏"
              className="absolute -left-3 top-1/2 z-10 flex -translate-y-1/2 flex-col items-center gap-1 rounded-l-lg border border-r-0 border-foreground/12 bg-card px-1 py-2 text-3xs text-muted-foreground shadow-panel transition hover:text-foreground"
            >
              <MessageSquare className="size-3" />
              {unresolvedCount > 0 ? (
                <span className="rounded-full bg-brand/15 px-1 text-foreground">
                  {unresolvedCount}
                </span>
              ) : null}
            </button>
            <div className="xl:sticky xl:top-20 xl:max-h-[calc(100vh-6.5rem)] xl:overflow-y-auto">
              <DocComments
                docId={docId}
                canEdit={!readOnly}
                canComment
                spanKinds={spanKinds}
                currentHashes={spanHashes}
                spanRaws={spanRaws}
                draftAnchorSeq={draftAnchorSeq}
                onDraftAnchorConsumed={consumeDraftAnchor}
                data={commentsData}
                variant="rail"
                onClose={() => setCommentsOpenPersist(false)}
              />
            </div>
          </aside>
        ) : null}
      </div>

      {/* 右缘竖向拉手（§13.1）：收起时任何滚动位置都在，不用回顶部找入口。
          视口中线右侧，避开右下角可拖动的鲁姆与滚动条；xl 展开后由上面的
          吸附拉手接管。 */}
      {canViewComments && !commentsOpen ? (
        <button
          type="button"
          onClick={() => setCommentsOpenPersist(true)}
          aria-expanded={false}
          aria-label={
            unresolvedCount > 0 ? `打开评论，${unresolvedCount} 条未解决` : "打开评论"
          }
          title="查看评论"
          className="fixed right-0 top-1/2 z-40 flex -translate-y-1/2 flex-col items-center gap-1.5 rounded-l-lg border border-r-0 border-foreground/12 bg-card px-1.5 py-2.5 text-2xs text-muted-foreground shadow-panel transition hover:text-foreground print:hidden"
        >
          <MessageSquare className="size-3.5" />
          <span className="[writing-mode:vertical-rl] tracking-widest">评论</span>
          {unresolvedCount > 0 ? (
            <span className="rounded-full bg-brand/15 px-1 py-0.5 text-3xs text-foreground">
              {unresolvedCount}
            </span>
          ) : null}
        </button>
      ) : null}

      {/* <xl：评论走右侧抽屉（与历史同款几何），不把正文往下推。
          只在窄屏挂载——宽屏只有右栏一套，杜绝"遮罩在、内容不在"的空浮层。 */}
      {!isXl && commentsOpen && canViewComments ? (
        <Dialog open onOpenChange={(open) => setCommentsOpenPersist(open)}>
          <DialogContent
            hideClose
            aria-label="文档评论"
            overlayClassName="xl:hidden"
            className="left-auto right-0 top-0 flex h-full w-full max-w-md translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-y-0 border-r-0 p-0 print:hidden xl:hidden data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right"
          >
            <DocComments
              docId={docId}
              canEdit={!readOnly}
              canComment
              spanKinds={spanKinds}
              currentHashes={spanHashes}
              spanRaws={spanRaws}
              draftAnchorSeq={draftAnchorSeq}
              onDraftAnchorConsumed={consumeDraftAnchor}
              data={commentsData}
              variant="drawer"
              onClose={() => setCommentsOpenPersist(false)}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );

  function handleDragEnd() {
    setDraggingId(null);
    setDropAt(null);
  }
}

/**
 * "更多"菜单（P2 §9 拍板）：源码模式收进来，定位是修复出口——
 * 块渲染不出来 / 想看原文时才进，不与主编辑路径并排抢注意力。
 */
function SourceModeMenu({
  active,
  onToggle,
  blocksCount,
}: {
  active: boolean;
  onToggle: () => void;
  blocksCount: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-2xs font-medium transition ${
          active
            ? "border-foreground/25 bg-foreground/[0.06] text-foreground"
            : "border-foreground/12 bg-card text-muted-foreground shadow-panel hover:border-foreground/25 hover:text-foreground"
        }`}
      >
        更多
        <ChevronDown className="size-3" />
      </button>
      {open ? (
        <div
          className="panel-pop absolute left-0 top-8 z-30 w-52 rounded-lg border border-foreground/12 bg-card py-1 shadow-panel-lg"
          onMouseLeave={() => setOpen(false)}
        >
          {/* 块数从工具栏搬来：要看的时刻在这（排查渲染问题时），不必常驻。 */}
          <p className="border-b border-foreground/[0.06] px-3 pb-1.5 pt-0.5 text-3xs text-muted-foreground/70">
            当前 {blocksCount} 块
          </p>
          <button
            type="button"
            onClick={() => {
              onToggle();
              setOpen(false);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-muted-foreground transition hover:bg-foreground/[0.04] hover:text-foreground"
          >
            <Code2 className="size-3" />
            {active ? "回到预览" : "源码模式（修复出口）"}
          </button>
          <p className="px-3 pb-1.5 pt-1 text-3xs leading-relaxed text-muted-foreground/70">
            直接改 markdown 原文，围栏渲染不出来时从这里看与修。
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** 保存状态：只在"有话说"的时候占位，避免一行常驻文字把正文挤下去。 */
function SaveIndicator({
  status,
  error,
  conflict,
  savedAt,
}: {
  status: "idle" | "saving" | "saved" | "error" | "conflict";
  error: string | null;
  conflict: boolean;
  savedAt: number | null;
}) {
  if (conflict) {
    return <span className="text-2xs text-destructive">有冲突，未保存</span>;
  }
  if (status === "saving") {
    return (
      <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />
        保存中…
      </span>
    );
  }
  if (status === "saved") {
    return (
      <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground">
        <Check className="size-3" />
        已保存{savedAt ? <SavedAgo at={savedAt} /> : null}
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="inline-flex max-w-64 items-center gap-1 truncate text-2xs text-destructive" title={error ?? undefined}>
        <AlertTriangle className="size-3 shrink-0" />
        {error ?? "保存失败"}
      </span>
    );
  }
  return null;
}

/** "已保存 · 刚刚 / N 分钟前"：让用户随时能回答"现在这份是新的吗"。 */
function SavedAgo({ at }: { at: number }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 15000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.floor((Date.now() - at) / 1000);
  const label =
    seconds < 60
      ? "刚刚"
      : seconds < 3600
        ? `${Math.floor(seconds / 60)} 分钟前`
        : seconds < 86400
          ? `${Math.floor(seconds / 3600)} 小时前`
          : `${Math.floor(seconds / 86400)} 天前`;
  return <span className="text-muted-foreground/70">· {label}</span>;
}
