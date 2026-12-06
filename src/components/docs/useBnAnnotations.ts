"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";

import {
  bnBlocksToDoc,
  getDocEditor,
  type DocBlockNode,
} from "@/lib/documents/blocknote-serialize";
import {
  blockHintFor,
  blockSignature,
  bnContentTypeToKind,
  hintMatches,
  normalizeAnchorText,
  type CommentAnchorDraft,
} from "@/lib/documents/comment-anchor";

import type { LiveEditor } from "./blocknote-schema";
import type { InlineCommentItem } from "./useDocCommentsController";

export interface BnQuickComment {
  blockId: string;
  top: number;
  /** 悬停的是代码块：额外给一个复制按钮（内容取 pre 的 textContent）。 */
  isCode?: boolean;
  code?: string;
}

export interface BnQuickComposer {
  /** 块级锚点草稿（kind + 块指纹 + hint），发表时不再换算 span 下标。 */
  draft: CommentAnchorDraft;
  top: number;
}

/**
 * 块旁批注（从 BlockNoteDocEditor 抽出）。
 *
 *  - **悬停快捷评论**（§5.1，飞书/语雀形态）：悬停任意块，页边浮出 💬；
 *    点击在该块旁弹出输入浮层就地评论。锚点是**块级**的（kind + 块指纹 +
 *    hint），不再把块换算成 span 下标——纯文本文档里那样会全部塌成第 0 块。
 *  - **代码块复制**：悬停代码块时在右上角给复制按钮。
 *  - **淡显批注行**（§5.1 旁注形态）：按评论的 hint（发表块归一化文本）
 *    逐块匹配挂回，不再依赖 seq；布局变化时重测。
 */
export function useBnAnnotations({
  content,
  editor,
  canComment,
  postDraft,
  inlineComments,
}: {
  content: string;
  editor: LiveEditor;
  canComment: boolean;
  postDraft?: (body: string, mentions: string[], draft: CommentAnchorDraft) => Promise<void>;
  inlineComments?: InlineCommentItem[];
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [quickComment, setQuickComment] = useState<BnQuickComment | null>(null);
  /** 复制成功的块（按钮换成对勾 2 秒）。 */
  const [copiedBlockId, setCopiedBlockId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );
  /** 已点开的浮层：块级锚点草稿 + 位置。悬停按钮在浮层开着时让位。 */
  const [quickComposer, setQuickComposer] = useState<BnQuickComposer | null>(null);
  const rafRef = useRef<number | null>(null);

  const handleMouseMove = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!canComment || !postDraft) return;
      const { target } = event;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        const wrap = wrapRef.current;
        const node = target as HTMLElement | null;
        // 指针在 💬 按钮上：保持现状（按钮是 wrapper 的 DOM 子节点，
        // mousemove 会冒泡上来，不能把它当"移出块"清掉）。
        if (btnRef.current?.contains(node)) return;
        const el = node?.closest("[data-id]") as HTMLElement | null;
        // 编辑器内边距 / 块间空隙没有 [data-id] 祖先：**保持当前按钮**。
        // 之前在这里清除 hover，导致移向页边按钮的路上（先经过这些空白区）
        // 按钮提前消失——永远够不着。
        if (!el || !wrap || !wrap.contains(el)) return;
        const blockId = el.getAttribute("data-id");
        if (!blockId) return;
        const elRect = el.getBoundingClientRect();
        const wrapRect = wrap.getBoundingClientRect();
        // 代码块额外给复制按钮：从块内 pre 取原始文本（保真，不取 markdown）。
        const codeHost = el.matches('[data-content-type="codeBlock"]')
          ? el
          : el.querySelector<HTMLElement>('[data-content-type="codeBlock"]');
        const isCode = Boolean(codeHost);
        const code = isCode ? (codeHost?.querySelector("pre code")?.textContent ?? "") : undefined;
        // 代码块用代码面（而不是外层块）的顶对齐，复制按钮才与语言 pill 同一行。
        const anchorRect = codeHost?.getBoundingClientRect() ?? elRect;
        const top = Math.max(0, anchorRect.top - wrapRect.top);
        // 同一块、同一位置、同一类型、同一内容时保持原对象：mousemove 每帧
        // 都 setState 会让整棵编辑器重渲染（React DevTools 可见的掉帧源）。
        setQuickComment((prev) =>
          prev &&
          prev.blockId === blockId &&
          Math.abs(prev.top - top) < 1 &&
          Boolean(prev.isCode) === isCode &&
          (prev.code ?? "") === (code ?? "")
            ? prev
            : { blockId, top, isCode, code },
        );
      });
    },
    [canComment, postDraft],
  );

  const handleMouseLeave = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    // 离开目标不是 💬 按钮才清除：按钮定位在 wrapper 边界之外，
    // 移向它时会先离开 wrapper——这时清了按钮就永远点不到。
    // relatedTarget 在快速移出窗口时可能不是 Node（实测会抛
    // "parameter 1 is not of type 'Node'"），必须先 instanceof 判别。
    const to = event.relatedTarget;
    if (to instanceof Node && btnRef.current?.contains(to)) return;
    setQuickComment(null);
  }, []);

  /** 编辑态代码块的一键复制（与只读 CodeBlock 的交互一致：对勾 2 秒）。 */
  const copyBlockCode = useCallback(async () => {
    const code = quickComment?.code;
    const blockId = quickComment?.blockId;
    if (!code || !blockId) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopiedBlockId(blockId);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedBlockId(null), 2000);
    } catch {
      // 非安全上下文 / 用户拒权：保持原状，用户仍可手动选中复制。
    }
  }, [quickComment]);

  const openQuickComposer = useCallback(() => {
    if (!quickComment || !postDraft) return;
    const block = editor.getBlock(quickComment.blockId) as unknown as
      | (DocBlockNode & { type?: string })
      | undefined;
    let draft: CommentAnchorDraft = { seq: null };
    if (block) {
      const blockMarkdown = bnBlocksToDoc(getDocEditor(), [block]);
      const kind = bnContentTypeToKind(block.type ?? "");
      const hint = blockHintFor(blockMarkdown);
      // 块级锚点：kind + 块指纹 + hint。定位靠引文/hint 全文搜索，
      // 旁注行靠 hint 挂回这一块——都不再依赖 span 下标。
      draft = {
        seq: null,
        blockKind: kind,
        blockSig: blockSignature(blockMarkdown),
        ...(hint ? { hint } : {}),
      };
    }
    setQuickComposer({ draft, top: quickComment.top });
    setQuickComment(null);
  }, [quickComment, postDraft, editor]);

  // ---- 块旁淡显评论行（§5.1 旁注形态，BlockNote 主路径）----
  // 只读路径的 DocBlock 有 inlineComments 淡显行，主编辑路径之前没有——
  // 发表过的评论只进底部面板，正文旁边看不到。现在按评论的 hint（发表块
  // 归一化文本）与每个顶层块的归一化 markdown 逐块比对挂回；对不上的
  // （旧评论/无 hint）不上块旁，面板里仍有全量。
  const [inlineRows, setInlineRows] = useState<
    Array<{ blockId: string; top: number; items: InlineCommentItem[] }>
  >([]);
  /**
   * 布局版本：wrapper 尺寸变化（窗口缩放 / 图片加载 / 侧栏开合）时 +1，
   * 触发批注行重测。此前只在 content 变化时测一次，页面布局一变批注就漂移。
   */
  const [layoutTick, setLayoutTick] = useState(0);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    // jsdom 没有 ResizeObserver（UI 回归测试会直接渲染本组件）：有则监听，
    // 没有就只靠 window.resize，不能让测试环境整页崩掉。
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => setLayoutTick((t) => t + 1))
        : null;
    ro?.observe(wrap);
    const onResize = () => setLayoutTick((t) => t + 1);
    window.addEventListener("resize", onResize);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, []);

  useEffect(() => {
    const list = inlineComments;
    if (!list || list.length === 0) {
      setInlineRows([]);
      return;
    }
    const wrap = wrapRef.current;
    if (!wrap) return;
    const wrapRect = wrap.getBoundingClientRect();
    // 每个顶层块：blockId + 顶坐标 + 归一化 markdown（与 hint 同口径）。
    type Info = { blockId: string; top: number; norm: string };
    const infos: Info[] = [];
    for (const el of wrap.querySelectorAll<HTMLElement>(".bn-block-outer[data-id]")) {
      const blockId = el.getAttribute("data-id");
      if (!blockId) continue;
      const block = editor.getBlock(blockId) as unknown as DocBlockNode | undefined;
      if (!block) continue;
      const md = bnBlocksToDoc(getDocEditor(), [block]);
      infos.push({
        blockId,
        // 页边批注与块**顶**对齐（与只读路径 DocBlock 的 aside top-0 一致）。
        top: el.getBoundingClientRect().top - wrapRect.top,
        norm: normalizeAnchorText(md),
      });
    }
    const byBlock = new Map<Info, InlineCommentItem[]>();
    for (const item of list) {
      if (!item.hint) continue;
      const target = infos.find((i) => hintMatches(item.hint!, i.norm));
      if (!target) continue;
      byBlock.set(target, [...(byBlock.get(target) ?? []), item]);
    }
    const rows = [...byBlock].map(([info, items]) => ({
      blockId: info.blockId,
      top: info.top,
      items,
    }));
    rows.sort((a, b) => a.top - b.top);
    setInlineRows(rows);
  }, [content, inlineComments, editor, layoutTick]);

  return {
    wrapRef,
    btnRef,
    quickComment,
    copiedBlockId,
    quickComposer,
    setQuickComposer,
    inlineRows,
    handleMouseMove,
    handleMouseLeave,
    copyBlockCode,
    openQuickComposer,
  };
}
