"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Code2, Loader2, MessageSquare, RotateCcw } from "lucide-react";

import { BlockContextProvider, type BlockContextValue } from "@/components/render/block-context";
import { patchBlockContent } from "@/lib/chat/block-patch";
import { parseBlocks, scanBlockSpans } from "@/lib/chat/blocks-parser";
import { blockHash, resolveAnchor } from "@/lib/documents/comment-anchor";
import { mascotSend } from "@/lib/mascot/store";

import { DocComments, useDocComments, type CommentItem } from "./DocComments";
import {
  appendBlock,
  deleteBlock,
  insertBlockAfter,
  moveBlock,
  type InsertableBlock,
} from "@/lib/documents/serialize";

import { DocBlock } from "./DocBlock";
import { DocHistory } from "./DocHistory";
import { InsertBlockMenu } from "./InsertBlockMenu";
import { MarkdownSourceEditor } from "./MarkdownSourceEditor";
import { useDocumentEditor } from "./useDocumentEditor";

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
  } = useDocumentEditor({ docId, initialContent, initialUpdatedAt });

  // 409 冲突 / 保存失败时让鲁姆"断丝"（方案 §3.1）。自动保存成功不发事件：
  // 400ms 防抖下它会跟着每次敲击闪烁，太吵。
  useEffect(() => {
    if (status === "conflict") mascotSend("CONFLICT");
    if (status === "error") mascotSend("STREAM_ERROR");
  }, [status]);

  const [sourceMode, setSourceMode] = useState(false);
  /** 删块后的 5 秒撤销：只保留"删之前的整份内容"，不依赖版本表。 */
  const [undo, setUndo] = useState<{ prev: string; label: string } | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  function removeBlock(blockId: string, label: string) {
    const prev = content;
    update(deleteBlock(content, blockId));
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndo({ prev, label });
    undoTimerRef.current = setTimeout(() => setUndo(null), 5000);
  }

  const blocks = useMemo(() => parseBlocks(content, { messageId: docId }), [content, docId]);

  // 评论锚点的"当前序列"（团队协作 §5.1）：与块解析同源（scanBlockSpans），
  // hash 只在内容真正变化时重算。面板的失配判定和发表的锚点三元组都用它。
  const { spanKinds, spanHashes } = useMemo(() => {
    const spans = scanBlockSpans(content);
    return {
      spanKinds: spans.map((s) => s.kind),
      spanHashes: spans.map((s) => blockHash(s.raw)),
    };
  }, [content]);

  /** 评论面板开关 + "从第 N 块进面板"的预填锚点。 */
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [draftAnchorSeq, setDraftAnchorSeq] = useState<number | null>(null);

  const commentBlock = useCallback((seq: number) => {
    setCommentsOpen(true);
    setDraftAnchorSeq(seq);
  }, []);

  /** 面板消费掉预填锚点后回调置空（hooks 规矩：稳定引用，不进条件渲染）。 */
  const consumeDraftAnchor = useCallback(() => setDraftAnchorSeq(null), []);

  // 评论数据源：面板与块旁淡显行共用（能看文档就能看评论，恒拉取）。
  const commentsData = useDocComments(docId, canViewComments);
  const unresolvedCount = commentsData.items.filter((c) => !c.resolved).length;

  /**
   * 块旁淡显行（§5.1 的"旁注"形态）：未解决、锚定到块、且对位成功（located /
   * moved）的评论按 seq 分组；失配的与已解决的不上块旁（面板里有全量）。
   */
  const inlineBySeq = useMemo(() => {
    const map = new Map<number, Array<{ id: string; author: string; body: string; moved: boolean }>>();
    if (!canViewComments) return map;
    for (const item of commentsData.items) {
      if (item.resolved || !item.anchor) continue;
      const ra = resolveAnchor(item.anchor, spanHashes);
      if (ra.status === "lost") continue;
      const list = map.get(ra.seq) ?? [];
      list.push({
        id: item.id,
        author: item.author,
        body: item.body,
        moved: ra.status === "moved",
      });
      map.set(ra.seq, list);
    }
    return map;
  }, [canViewComments, commentsData.items, spanHashes]);

  function insertBelow(blockId: string, entry: InsertableBlock) {
    pendingInsertRef.current = {
      afterId: blockId,
      prevCount: blocks.length,
      // 插在 markdown 段后面时两段会被解析成一个块（markdown 段没有独立身份），
      // 那种情况下自动开面板反而会打开"下一块"，所以只给围栏块自动开。
      wantEdit: entry.kind !== "markdown",
    };
    update(insertBlockAfter(content, blockId, entry.markdown));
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
        update(patchBlockContent(content, block, props));
      },
    }),
    [blocks, content, update, readOnly],
  );

  return (
    <div>
      {/* 工具条：左边是"加东西"，右边是"存到哪了" */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-foreground/[0.07] pb-2 print:hidden">
        {/* 只读视角没有写入口：插入菜单与源码模式都不出现（历史/保存态保留，
            版本抽屉 view 档可读）。 */}
        {!readOnly ? (
          <div className="flex items-center gap-1.5">
            {/* 这里语义是"加到文末"；想插在某块后面，用那一块操作条里的 + 号。 */}
            <InsertBlockMenu
              onPick={(entry) => update(appendBlock(content, entry.markdown))}
            />

            <button
              type="button"
              onClick={() => setSourceMode((v) => !v)}
              title="直接编辑 markdown 原文（块渲染不出来时从这里改）"
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                sourceMode
                  ? "border-foreground/25 bg-foreground/[0.06] text-foreground"
                  : "border-foreground/12 bg-card text-muted-foreground shadow-panel hover:border-foreground/25 hover:text-foreground"
              }`}
            >
              <Code2 className="size-3" />
              {sourceMode ? "回到预览" : "源码"}
            </button>
          </div>
        ) : null}

        <div className="flex items-center gap-3">
          {/* 评论开关：能看文档就能看评论流（view 只读）；「与我共享」接收者
              虽然 readOnly，面板是旁注不是写动作，不撞权限。未解决计数做
              徽标——不点开面板也知道有讨论在进行。 */}
          {canViewComments ? (
            <button
              type="button"
              onClick={() => setCommentsOpen((v) => !v)}
              title="块级评论"
              aria-expanded={commentsOpen}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                commentsOpen
                  ? "border-brand/50 bg-brand/10 text-foreground"
                  : "border-foreground/12 bg-card text-muted-foreground shadow-panel hover:border-foreground/25 hover:text-foreground"
              }`}
            >
              <MessageSquare className="size-3" />
              评论
              {unresolvedCount > 0 ? (
                <span className="rounded-full bg-brand/15 px-1.5 text-[10px] text-foreground">
                  {unresolvedCount}
                </span>
              ) : null}
            </button>
          ) : null}
          {/* 块数从当前内容实时数：首屏那份是服务端算的，编辑一次就不准了。 */}
          {!sourceMode ? (
            <span className="text-[11px] text-muted-foreground">{blocks.length} 块</span>
          ) : null}
          <DocHistory
            docId={docId}
            content={content}
            updatedAt={updatedAt}
            onRestored={(doc) => reset(doc.content, doc.updatedAt)}
          />
          <SaveIndicator status={status} error={error} conflict={Boolean(conflictDoc)} />
        </div>
      </div>

      {/* 块级评论流（团队协作 §5.1）：canComment 档可写，view 只读。 */}
      {commentsOpen && canViewComments ? (
        <DocComments
          docId={docId}
          canEdit={!readOnly}
          canComment
          spanKinds={spanKinds}
          currentHashes={spanHashes}
          draftAnchorSeq={draftAnchorSeq}
          onDraftAnchorConsumed={consumeDraftAnchor}
          data={commentsData}
        />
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
              className="rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-foreground shadow-panel transition hover:border-foreground/25"
            >
              以服务端为准
            </button>
            <button
              type="button"
              onClick={overwrite}
              className="rounded-md border border-destructive/30 px-2 py-1 text-[11px] font-medium text-destructive transition hover:bg-destructive/10"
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
          />
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            改的是事实来源：围栏写坏了不会被清洗，预览里会退化成源码文本（和对话里的降级行为一致）。
            Tab / Shift+Tab 缩进，Ctrl/⌘+F 查找。输入 [[ 会弹出双链候选（链接到库里的其它文档，保存后对方页面的「链入此页」能看到本文档）。
          </p>
        </div>
      ) : blocks.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-dashed border-foreground/15 p-8 text-center">
          {readOnly ? (
            <p className="text-sm text-muted-foreground">这份文档还没有内容。</p>
          ) : (
            <p className="text-sm text-muted-foreground">
              这份文档还没有内容。可以
              <button
                type="button"
                onClick={() => update(appendBlock(content, "## 小标题\n\n正文"))}
                className="mx-1 font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground"
              >
                插入一段正文
              </button>
              ，或者切到「源码」直接写。
            </p>
          )}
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
                canMoveUp={index > 0}
                canMoveDown={index < blocks.length - 1}
                onMove={(direction) => update(moveBlock(content, block.id, direction))}
                onDelete={() => removeBlock(block.id, `${index + 1} 块（${block.kind}）`)}
                onPatch={(blockId, props) => {
                  const target = blocks.find((item) => item.id === blockId);
                  if (!target) return;
                  update(patchBlockContent(content, target, props));
                }}
                onInsertBelow={(entry) => insertBelow(block.id, entry)}
                flash={flashIndex === index}
                autoEdit={autoEditIndex === index}
                onAutoEditHandled={handleAutoEditHandled}
              />
            ))}
          </div>
        </BlockContextProvider>
      )}

      {/* 删块的撤销：P1 只能 confirm，删掉就真没了。这里给 5 秒后悔期，
          不引入整篇 undo（那与自动保存、多标签页天然冲突）。 */}
      {undo ? (
        <div className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-full border border-foreground/12 bg-foreground px-3 py-2 text-[11px] text-background shadow-panel-lg print:hidden">
          <span>已删除{undo.label}</span>
          <button
            type="button"
            onClick={() => {
              update(undo.prev);
              setUndo(null);
              if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
            }}
            className="inline-flex items-center gap-1 rounded-full bg-background/15 px-2 py-0.5 font-medium transition hover:bg-background/25"
          >
            <RotateCcw className="size-3" />
            撤销
          </button>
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
}: {
  status: "idle" | "saving" | "saved" | "error" | "conflict";
  error: string | null;
  conflict: boolean;
}) {
  if (conflict) {
    return <span className="text-[11px] text-destructive">有冲突，未保存</span>;
  }
  if (status === "saving") {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />
        保存中…
      </span>
    );
  }
  if (status === "saved") {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
        <Check className="size-3" />
        已保存
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="inline-flex max-w-64 items-center gap-1 truncate text-[11px] text-destructive" title={error ?? undefined}>
        <AlertTriangle className="size-3 shrink-0" />
        {error ?? "保存失败"}
      </span>
    );
  }
  return null;
}
