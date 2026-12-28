"use client";

import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
  type RefObject,
} from "react";
import dynamic from "next/dynamic";
import { Loader2, MessageSquare } from "lucide-react";

import {
  publishReaderOutline,
  requestReaderOutlineFocus,
} from "@/components/knowledge/reader-outline";
import { BlockContextProvider, type BlockContextValue } from "@/components/render/block-context";
import { patchBlockContent } from "@/lib/chat/block-patch";
import { parseBlocks, scanBlockSpans } from "@/lib/chat/blocks-parser";
import {
  anchorFieldsForSelection,
  blockHash,
  blockHintFor,
  blockSignature,
  hintMatches,
  normalizeAnchorText,
  type CommentAnchorDraft,
} from "@/lib/documents/comment-anchor";
import { DocHistory } from "@/lib/documents/doc-history";
import { buildOutline } from "@/lib/documents/outline";
import { mascotSend } from "@/lib/mascot/store";

import { Dialog, DialogContent } from "@/components/ui/dialog";

import { DocConflictBanner } from "./DocConflictBanner";
import { DocInfoRail } from "./DocInfoRail";
import { DocRail } from "./DocRail";
import { DocShortcutsDialog } from "./DocShortcutsDialog";
import { DocToolbar } from "./DocToolbar";
import { useDocCommentsController } from "./useDocCommentsController";
import {
  deleteBlock,
  insertBlockAfter,
  insertableBlocks,
  moveBlockTo,
  type InsertableBlock,
} from "@/lib/documents/serialize";

import { DocBlock } from "./DocBlock";
import { DocHistory as DocHistoryPanel } from "./DocHistory";
import { DocPresence } from "./DocPresence";
import { kindLabel } from "./DocComments";
import { InlineCommentComposer } from "./InlineCommentComposer";
import { MarkdownSourceEditor } from "./MarkdownSourceEditor";
import { SelectionCommentButton } from "./SelectionCommentButton";
import { useDocCommentHighlights } from "./useDocCommentHighlights";
import { useDocPresence } from "./useDocPresence";
import { useDomSelectionComment, type DomSelectionTarget } from "./useDomSelectionComment";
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
 * 内容列滚动条占宽（AppShell 的滚动容器自己滚，滚动条贴视口右缘）。
 *
 * 右缘评论拉手是 fixed 定位——按视口算坐标，有滚动条时会压在滚动条上，
 * 长文档拖滚动条会被挡住。这里从文档树往上找到真正滚动的祖先，
 * 实测「边框盒 - 内容盒」的差（即滚动条宽度）；无滚动条或覆盖式滚动条
 * 时为 0，拉手照旧贴边。
 *
 * 内容长高 / 窗口缩放会让滚动条出现或消失，所以同时观察滚动容器与
 * 内容列（最后一个子元素）的尺寸变化。
 */
function useScrollbarInset(anchorRef: RefObject<HTMLElement | null>) {
  const [inset, setInset] = useState(0);

  useLayoutEffect(() => {
    let node = anchorRef.current?.parentElement ?? null;
    while (node) {
      const overflowY = getComputedStyle(node).overflowY;
      if (overflowY === "auto" || overflowY === "scroll") break;
      node = node.parentElement;
    }
    if (!node) return;
    const scroller = node;

    const measure = () => {
      // 滚动容器没有边框，宽度差就是（经典）滚动条占宽。
      const width = scroller.offsetWidth - scroller.clientWidth;
      setInset((prev) => (prev === width ? prev : width));
    };
    measure();
    window.addEventListener("resize", measure);

    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(scroller);
    if (scroller.lastElementChild) ro?.observe(scroller.lastElementChild);

    return () => {
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, [anchorRef]);

  return inset;
}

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
 * ## 撤销/重做（编辑器升级方案 P0，docs/03-文档系统与协作/文档编辑器升级方案.md §5）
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
  railInfo,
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
  /**
   * 收起评论时右栏显示什么（xl）。页面注入「本页信息」——元信息卡，
   * 让恒定为评论预留的 18rem 沟槽在不看评论时也有内容，不再空出一大块；
   * 栏头的统一分段键在「评论 / 信息」两态间切换。不传则右栏收起时留白。
   */
  railInfo?: ReactNode;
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
    mergeFromServer,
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

  /**
   * 长文性能（D6）：解析 / 分块 / 大纲都是 O(全文) 的纯派生，不能让它们
   * 卡在每一次击键的同步渲染里。`useDeferredValue` 让正文输入先上屏，
   * 派生结果晚一帧更新；只读态没有连续输入，deferred 值首帧就与 content
   * 相等，行为不变。
   */
  const derivedContent = useDeferredValue(content);
  const blocks = useMemo(
    () => parseBlocks(derivedContent, { messageId: docId }),
    [derivedContent, docId],
  );

  // 评论锚点的"当前序列"（团队协作 §5.1）：与块解析同源（scanBlockSpans），
  // hash 只在内容真正变化时重算。面板的失配判定和发表的锚点三元组都用它。
  // spanRaws 给 BlockNote 编辑面的悬停快捷评论做"块 → span"对位。
  const { spanKinds, spanHashes, spanRaws } = useMemo(() => {
    const spans = scanBlockSpans(derivedContent);
    return {
      spanKinds: spans.map((s) => s.kind),
      spanHashes: spans.map((s) => blockHash(s.raw)),
      spanRaws: spans.map((s) => s.raw),
    };
  }, [derivedContent]);

  // 大纲（D1）：纯派生，不落库。标题结构指纹变化时才让观察器重建，
  // 正文普通击键不重绑 IntersectionObserver。
  const outline = useMemo(() => buildOutline(derivedContent), [derivedContent]);
  const outlineSignature = useMemo(
    () => outline.map((item) => `${item.level}:${item.text}`).join("|"),
    [outline],
  );

  // 阅读左栏（目录）：把正文派生的大纲发布给阅读外壳。
  // 走模块级 store 而不是 Context——DocEditor 在服务端渲染的 children 里，
  // store 不依赖组件树边界；签名不变时 store 内部会忽略，避免击键重渲染左栏。
  useEffect(() => {
    publishReaderOutline(docId, outline, outlineSignature);
  }, [docId, outline, outlineSignature]);

  // 评论副作用（开合 / 断点 / 偏好 / 数据源 / 锚点映射 / 快捷发表）收在 hook 里。
  const {
    commentsOpen,
    draftAnchor,
    isXl,
    commentAnchor,
    consumeDraftAnchor,
    setCommentsOpenPersist,
    commentsData,
    unresolvedCount,
    unreadCount,
    postComment,
    inlineComments,
  } = useDocCommentsController({ docId, canViewComments, spanKinds, spanHashes, spanRaws });

  // 评论引文高亮（C1）：CSS Custom Highlight 不碰 DOM，编辑/只读两面共用。
  const { locate: locateComment } = useDocCommentHighlights({
    items: commentsData.items,
    spanHashes,
    spanRaws,
    layoutKey: commentsOpen ? "open" : "closed",
  });

  /**
   * 页边淡显旁注（块右侧的评论小字）只在窄屏之外让位：
   *
   * xl 的右页边现在常驻右栏（评论 / 信息两页签），15rem 栏位与 15rem
   * 旁注行重叠，只能留一个。旁注行退役后，块右侧的小 brand 点仍保留
   * （它只探出正文 20px，落在正文与右栏之间 48px 的空隙里），“这段有
   * 讨论”的信号不丢，全量内容进右栏看。
   */
  const showMarginNotes = !isXl;

  /**
   * 右栏信息态（xl）：评论收起时，恒定为评论预留的沟槽显示「本页信息」。
   * 两态由栏头的统一切换键互切，右栏在 xl 始终有内容、正文宽度不变。
   */
  const showInfoRail = isXl && !commentsOpen && Boolean(railInfo);

  // 在线/编辑中（C3）：能看文档就订阅；只有真的有别人时才在工具条出现头像。
  const { others: presenceMembers, connected: presenceConnected } = useDocPresence({
    docId,
    enabled: canViewComments,
    editing: !readOnly && dirty,
  });

  /**
   * 抽屉关闭后把焦点还给右缘拉手（§13.4）。键盘 / 读屏用户关闭浮层后
   * 不应丢失位置；Radix 的默认 focus restore 依赖"打开时元素已获焦"，
   * Safari 点击按钮不聚焦，所以这里显式接管。等一帧让遮罩卸载完，
   * 避免被 Radix 的焦点管理覆盖。
   */
  const commentTabRef = useRef<HTMLButtonElement>(null);
  const closeCommentDrawer = useCallback(() => {
    setCommentsOpenPersist(false);
    window.setTimeout(() => commentTabRef.current?.focus(), 0);
  }, [setCommentsOpenPersist]);

  // 右缘评论拉手是 fixed：实测内容列滚动条占宽，让开滚动条（见 useScrollbarInset）。
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollbarInset = useScrollbarInset(rootRef);

  const openCommentsWithDraft = useCallback(
    (draft: CommentAnchorDraft) => {
      commentAnchor(draft);
    },
    [commentAnchor],
  );
  const openComments = useCallback(
    (seq: number | null) => {
      openCommentsWithDraft({ seq });
    },
    [openCommentsWithDraft],
  );

  /**
   * 选区评论就地浮层（阶段 2）：编辑/只读两面选中一句 → 直接在选区旁弹出
   * 输入框，不再跳到右侧评论面板。`rect` 是选区的视口坐标，打开时冻结，
   * 避免滚动后浮层跟丢。
   */
  const [selectionComposer, setSelectionComposer] = useState<{
    draft: CommentAnchorDraft;
    placement: { top: number; left: number };
  } | null>(null);
  const openSelectionComposer = useCallback(
    (draft: CommentAnchorDraft, rect: DomSelectionTarget["rect"]) => {
      const width = 288; // w-72
      const cardHeight = 190;
      const left = Math.min(
        Math.max(8, rect.left),
        Math.max(8, window.innerWidth - width - 8),
      );
      const below = rect.top + rect.height + 8;
      const top =
        below + cardHeight <= window.innerHeight
          ? below
          : Math.max(8, rect.top - cardHeight - 8);
      setSelectionComposer({ draft, placement: { top, left } });
    },
    [],
  );

  /**
   * 只读面的选区评论（C1）：`[data-doc-block]` 内选中一句 → 浮出「评论」。
   * 编辑面在 BlockNoteDocEditor 里自己采集，两条路最终都进同一个就地浮层。
   */
  const readonlyRootRef = useRef<HTMLDivElement>(null);
  const { target: readonlySelectionTarget, clear: clearReadonlySelection } = useDomSelectionComment({
    rootRef: readonlyRootRef,
    enabled: readOnly && canComment,
  });
  const pickReadonlySelection = useCallback(
    (target: DomSelectionTarget) => {
      // 方案 B：选区直接锚到**语义块**（代码块/段落/标题…），不再换算 span 下标。
      const hint = blockHintFor(target.blockText);
      const fields = anchorFieldsForSelection(target.blockText, target.start, target.end);
      openSelectionComposer(
        {
          seq: null,
          blockKind: target.blockKind,
          blockSig: target.blockSig,
          ...(hint ? { hint } : {}),
          ...(fields ?? { quote: target.text }),
        },
        target.rect,
      );
      clearReadonlySelection();
    },
    [clearReadonlySelection, openSelectionComposer],
  );

  /** 编辑面选区评论：同样进就地浮层（BlockNote 侧负责采集语义块）。 */
  const onEditorSelectionComment = useCallback(
    (draft: CommentAnchorDraft, rect: DomSelectionTarget["rect"]) => {
      openSelectionComposer(draft, rect);
    },
    [openSelectionComposer],
  );
  /** 工具条「大纲」：聚焦阅读左栏的目录；窄屏由 ReaderFrame 打开抽屉。 */
  const openOutline = useCallback(() => {
    requestReaderOutlineFocus();
  }, []);

  /**
   * 快捷键帮助（D8）：`?`（Shift+/）在正文外打开。输入框 / 可编辑区 /
   * 下拉里不抢键——用户真的在打问号时，帮助面板不该弹出来。
   */
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const isQuestion = event.key === "?" || (event.key === "/" && event.shiftKey);
      if (!isQuestion) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) {
        return;
      }
      event.preventDefault();
      setShortcutsOpen(true);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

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

  // 正文图片失效（剪藏外链签名过期 / 源站删除）：破图时浏览器只画 alt（文件名），
  // 看起来像文档坏了。这里把 alt 换成人话并打 `data-broken`，样式在 globals.css。
  // 监听容器捕获阶段的 error：编辑面与只读面共用 rootRef，一处覆盖两条路径。
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const mark = (img: HTMLImageElement) => {
      if (img.dataset.broken === "1" || img.naturalWidth > 0) return;
      img.dataset.broken = "1";
      img.alt = "图片无法加载（原图链接可能已失效）";
    };
    const onError = (event: Event) => {
      if (event.target instanceof HTMLImageElement) mark(event.target);
    };
    const scan = (node: ParentNode) => {
      node.querySelectorAll("img").forEach((img) => {
        if (img.complete && img.naturalWidth === 0) mark(img);
      });
    };
    root.addEventListener("error", onError, true);
    // 挂载前就已失败的图不会再触发 error，先扫一遍存量。
    scan(root);
    // 编辑态新插入的图片（粘贴外链）也要提示：只看新增子树，开销与输入量同阶。
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        record.addedNodes.forEach((node) => {
          if (node instanceof HTMLImageElement) {
            if (node.complete && node.naturalWidth === 0) mark(node);
          } else if (node instanceof HTMLElement) {
            scan(node);
          }
        });
      }
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => {
      root.removeEventListener("error", onError, true);
      observer.disconnect();
    };
  }, []);

  // 多标签页预警（P0 §5.3）：听到对端保存就轻提示几秒。
  const [peerNote, setPeerNote] = useState(false);
  useEffect(() => {
    if (peerSavedAt === null) return;
    setPeerNote(true);
    const timer = setTimeout(() => setPeerNote(false), 6000);
    return () => clearTimeout(timer);
  }, [peerSavedAt]);

  // 撤销/重做按钮只在源码模式渲染，可用态也必须跟源码模式走。此前写成
  // `!sourceMode`，导致按钮出现时永远 disabled（记反了）。
  const canUndo = sourceMode && history.canUndo;
  const canRedo = sourceMode && history.canRedo;

  return (
    <div ref={rootRef}>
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

      {/* 编辑区 + 右栏：宽屏时右栏覆盖在预留的 18rem 沟槽上，不参与网格
          分栏，展开/收起不会改变正文与工具条宽度；右栏用 15rem，左侧留
          3rem 空隙，和正文拉开距离、不贴在一起。更窄的屏评论走抽屉。
          短文档有右栏（评论或信息）时给包裹层补足一屏高度，保证覆盖层里
          的 sticky 右栏有足够行程。 */}
      <div
        className={`relative ${
          isXl && (commentsOpen || showInfoRail)
            ? "xl:min-h-[calc(100dvh-var(--doc-rail-top,5rem)-1.5rem)]"
            : ""
        }`}
      >
        {/* 宽屏统一预留 18rem：收起时放页边旁注，展开时让右栏覆盖；
            右栏 15rem 贴右，左侧留 3rem 空隙。正文与工具条始终是同一条
            右边界，不受评论栏开合影响。 */}
        <div className={isXl ? "min-w-0 xl:pr-72" : "min-w-0"}>
          <DocToolbar
            readOnly={readOnly}
            sourceMode={sourceMode}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={runUndo}
            onRedo={runRedo}
            onToggleSourceMode={toggleSourceMode}
            blocksCount={blocks.length}
            presenceSlot={
              presenceMembers.length > 0 ? (
                <DocPresence members={presenceMembers} connected={presenceConnected} />
              ) : null
            }
            outlineCount={outline.length}
            onToggleOutline={openOutline}
            onOpenShortcuts={() => setShortcutsOpen(true)}
            historySlot={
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
            }
            save={{
              status,
              error,
              conflict: Boolean(conflictDoc),
              savedAt,
            }}
          />

          <DocConflictBanner
            peerNote={peerNote}
            conflict={Boolean(conflictDoc)}
            localContent={content}
            serverContent={conflictDoc?.content ?? ""}
            onTakeServer={takeServer}
            onOverwrite={overwrite}
            onMerge={mergeFromServer}
          />

      {/* 内容列已经按需预留了旁注沟槽（见上方），这里不再重复加右内边距。 */}
      <div>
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
          docId={docId}
          linkTargets={linkTargets?.filter((t) => t.id !== docId)}
          canComment={canComment}
          mentionOptions={commentsData.mentionOptions}
          onPostDraft={postComment}
          inlineComments={inlineComments}
          showMarginNotes={showMarginNotes}
          // 悬停 💬 任何时候都保留：用户要的是"在旁边就能评论"，
          // 不能因为打开全量列表就只剩栏底那个整篇输入框。
          showMarginActions={canComment}
          onOpenComments={() => openComments(null)}
          onSelectionComment={onEditorSelectionComment}
        />
      ) : blocks.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-dashed border-foreground/15 p-8 text-center">
          <p className="text-sm text-muted-foreground">这份文档还没有内容。</p>
        </div>
      ) : (
        <BlockContextProvider value={context}>
          <div ref={readonlyRootRef} className="mt-4 space-y-3">
            {blocks.map((block, index) => {
              // markdown 块有原文；富块用同序 span 原文（含围栏），退而用 id。
              const blockSource =
                block.kind === "markdown" ? block.source : (spanRaws[index] ?? block.id);
              const blockNorm = normalizeAnchorText(blockSource);
              const marginItems = showMarginNotes
                ? inlineComments
                    .filter((c) =>
                      c.seq !== undefined
                        ? c.seq === index
                        : c.hint
                          ? hintMatches(c.hint, blockNorm)
                          : false,
                    )
                    .map(({ id, author, body, moved }) => ({ id, author, body, moved }))
                : [];
              const hint = blockHintFor(blockSource);
              const quickAnchor: CommentAnchorDraft = {
                seq: null,
                blockKind: block.kind,
                blockSig: blockSignature(blockSource),
                ...(hint ? { hint } : {}),
              };
              return (
              <DocBlock
                key={block.id}
                block={block}
                readOnly={readOnly}
                canComment={canComment}
                onComment={canComment ? () => openComments(index) : undefined}
                quickComment={
                  canComment
                    ? {
                        draft: quickAnchor,
                        mentionOptions: commentsData.mentionOptions,
                        onPost: postComment,
                      }
                    : undefined
                }
                inlineComments={marginItems && marginItems.length > 0 ? marginItems : undefined}
                onOpenComments={canComment ? () => openComments(index) : undefined}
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
              );
            })}
            <SelectionCommentButton
              target={readonlySelectionTarget}
              onPick={pickReadonlySelection}
              onDismiss={clearReadonlySelection}
            />
          </div>
        </BlockContextProvider>
      )}
      </div>
      {selectionComposer ? (
        <InlineCommentComposer
          placement={{ mode: "fixed", ...selectionComposer.placement }}
          anchor={{
            label: selectionComposer.draft.blockKind
              ? kindLabel(selectionComposer.draft.blockKind)
              : selectionComposer.draft.seq !== null
                ? `锚定到第 ${selectionComposer.draft.seq + 1} 块`
                : null,
            ...(selectionComposer.draft.quote
              ? { quote: selectionComposer.draft.quote }
              : {}),
          }}
          mentionOptions={commentsData.mentionOptions}
          onSubmit={(body, mentions) =>
            postComment(body, mentions, selectionComposer.draft)
          }
          onClose={() => setSelectionComposer(null)}
        />
      ) : null}
        </div>

        {/* xl 常驻右栏（评论页签）：绝对定位覆盖在预留沟槽的右侧，与正文
            留出 1rem 空隙，不挤压正文。栏头是「评论 / 信息」统一切换键，
            不在栏里再放关闭键——右栏在 xl 始终有内容，没有"关闭"这一态。 */}
        {isXl && commentsOpen && canViewComments ? (
          <aside
            aria-label="文档侧栏"
            className="absolute inset-y-0 right-0 z-10 hidden w-[15rem] xl:block print:hidden"
          >
            {/* 右栏是定高 flex：头（tab）固定、列表自己滚、发表区吸底。
                不给外层 overflow-y-auto——那会把"列表滚动 + 输入吸底"退化成
                整栏一起滚，用户回看长列表时输入框会跟着跑掉。 */}
            <div className="rail-in xl:sticky xl:top-[var(--doc-rail-top,5rem)] xl:flex xl:h-[calc(100dvh-var(--doc-rail-top,5rem)-1.5rem)] xl:min-h-0 xl:flex-col">
              <DocRail
                variant="rail"
                onClose={() => setCommentsOpenPersist(false)}
                onShowInfo={() => setCommentsOpenPersist(false)}
                unread={unreadCount}
                commentProps={{
                  docId,
                  canEdit: !readOnly,
                  canComment,
                  spanKinds,
                  currentHashes: spanHashes,
                  spanRaws,
                  draftAnchor,
                  onDraftAnchorConsumed: consumeDraftAnchor,
                  data: commentsData,
                  onLocate: locateComment,
                }}
              />
            </div>
          </aside>
        ) : null}

        {/* xl 右栏信息态：评论收起时，同一条 15rem 栏位改放「本页信息」——
            恒定为评论预留的沟槽不再空置。几何与评论栏一致（贴右、sticky），
            切换时正文宽度不动。 */}
        {showInfoRail ? (
          <aside
            aria-label="本页信息"
            className="absolute inset-y-0 right-0 z-10 hidden w-[15rem] xl:block print:hidden"
          >
            {/* 信息栏按内容定高（评论栏是定高满屏），只把最大高度压到一屏：
                内容少时不留一大截空卡片，内容多时栏内自己滚。 */}
            <div className="xl:sticky xl:top-[var(--doc-rail-top,5rem)] xl:flex xl:flex-col">
              <DocInfoRail
                unresolved={unresolvedCount}
                unread={unreadCount}
                onShowComments={
                  canViewComments ? () => setCommentsOpenPersist(true) : undefined
                }
              >
                {railInfo}
              </DocInfoRail>
            </div>
          </aside>
        ) : null}
      </div>

      {/* 右缘竖向拉手（§13.1）：**窄屏**的评论入口（点开右侧抽屉）。
          视口中线右侧，避开右下角可拖动的鲁姆；right 用实测滚动条宽度回退，
          有滚动条时让开它（否则长文档拖不动滚动条）。xl 不用它——右栏常驻，
          栏头就有「评论 / 信息」切换键，两个入口叠在一起会互相遮挡。 */}
      {canViewComments && !commentsOpen && !showInfoRail ? (
        <button
          ref={commentTabRef}
          type="button"
          onClick={() => openComments(null)}
          aria-expanded={false}
          aria-label={
            unreadCount > 0
              ? `打开评论，${unreadCount} 条未读`
              : unresolvedCount > 0
                ? `打开评论，${unresolvedCount} 条未解决`
                : "打开评论"
          }
          title={unreadCount > 0 ? `${unreadCount} 条未读评论` : "查看评论"}
          style={{ right: scrollbarInset }}
          className="fixed right-0 top-1/2 z-40 flex -translate-y-1/2 flex-col items-center gap-1.5 rounded-l-lg border border-r-0 border-foreground/12 bg-card px-1.5 py-2.5 text-2xs text-muted-foreground shadow-panel transition hover:text-foreground print:hidden"
        >
          <MessageSquare className="size-3.5" />
          <span className="[writing-mode:vertical-rl] tracking-widest">评论</span>
          {unreadCount > 0 ? (
            <span className="rounded-full bg-brand px-1 py-0.5 text-3xs font-semibold text-brand-foreground">
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          ) : unresolvedCount > 0 ? (
            <span className="rounded-full bg-brand/15 px-1 py-0.5 text-3xs text-foreground">
              {unresolvedCount}
            </span>
          ) : null}
        </button>
      ) : null}

      {/* <xl：评论走右侧抽屉（与历史同款几何），不把正文往下推。
          只在窄屏挂载——宽屏只有右栏一套，杜绝"遮罩在、内容不在"的空浮层。 */}
      {!isXl && commentsOpen && canViewComments ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (open) setCommentsOpenPersist(true);
            else closeCommentDrawer();
          }}
        >
          <DialogContent
            hideClose
            aria-label="文档侧栏"
            overlayClassName="xl:hidden"
            className="left-auto right-0 top-0 flex h-full w-full max-w-md translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-y-0 border-r-0 p-0 print:hidden xl:hidden data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right"
          >
            <DocRail
              variant="drawer"
              onClose={closeCommentDrawer}
              commentProps={{
                docId,
                canEdit: !readOnly,
                canComment,
                spanKinds,
                currentHashes: spanHashes,
                spanRaws,
                draftAnchor,
                onDraftAnchorConsumed: consumeDraftAnchor,
                data: commentsData,
                onLocate: locateComment,
              }}
            />
          </DialogContent>
        </Dialog>
      ) : null}

      <DocShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </div>
  );

  function handleDragEnd() {
    setDraggingId(null);
    setDropAt(null);
  }
}


