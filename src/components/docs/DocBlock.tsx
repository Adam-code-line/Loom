"use client";

import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { GripVertical, MessageSquare, Pencil, Trash2 } from "lucide-react";

import { BlockScheduler } from "@/components/render/BlockScheduler";
import { BlockEditPanel } from "@/components/render/BlockEditPanel";
import { editableProps } from "@/lib/chat/block-patch";
import type { ParsedBlock } from "@/lib/chat/blocks-parser";
import type { CommentAnchorDraft } from "@/lib/documents/comment-anchor";
import type { InsertableBlock } from "@/lib/documents/serialize";

import { kindLabel } from "./DocComments";
import { InlineCommentComposer } from "./InlineCommentComposer";
import { InsertBlockMenu } from "./InsertBlockMenu";

/**
 * 文档里的一个块：渲染 + 悬浮操作条（编辑 / 在下方插入 / 拖拽 / 删除）。
 *
 * 与对话里的 `ChatBlock` 长得像但**不做同一件事**：
 *   - 对话里的操作条还有"存为文档"，文档里不需要（它已经是文档了）；
 *   - 文档里的操作条多了"在下方插入"与拖拽 handle，那是"重排"的入口。
 *
 * 重排从"上移 / 下移按钮"换成了**拖拽 handle**（编辑器升级方案 P1 §6.2）：
 * 一维列表用 HTML5 原生 DnD 就够，不引 dnd-kit；drop 后走 serialize 的
 * `moveBlockTo`，与旧按钮同一条"切片重排"语义，协议不动。
 * 上移/下移按钮退役：六个方向键挤在悬浮条里，不如抓住 handle 一拖直观。
 *
 * 编辑面板从 P2 起是**锚在块上的浮层**，不是流内元素：
 * 之前跟在块内容末尾，markdown 长文的面板会沉到几百像素之外、看起来像"停在下一块上"，
 * 而且会把后面的块往下推。浮层只覆盖、不占位。
 */
export function DocBlock({
  block,
  onDelete,
  onPatch,
  onInsertBelow,
  flash = false,
  autoEdit = false,
  onAutoEditHandled,
  readOnly = false,
  canComment = false,
  onComment,
  quickComment,
  inlineComments,
  onOpenComments,
  dragging = false,
  dropLine = null,
  onDragStartBlock,
  onDragEndBlock,
  onDragOverBlock,
  onDropOnBlock,
}: {
  block: ParsedBlock;
  onDelete: () => void;
  onPatch: (blockId: string, props: Record<string, unknown>) => void;
  /** 在这一块下方插入（位置由调用方用 `insertBlockAfter` 决定）。 */
  onInsertBelow: (entry: InsertableBlock) => void;
  /** 刚插入的块：滚到它 + 描边，给"插到哪了"一个反馈。 */
  flash?: boolean;
  /** 插入围栏块之后自动打开编辑面板。 */
  autoEdit?: boolean;
  onAutoEditHandled?: () => void;
  /**
   * 只读（团队协作 P0 收敛）：view/comment 接收者没有 edit 档，整条悬浮
   * 操作条（编辑/插入/拖拽/删除）不渲染——块退化为纯阅读视图。
   */
  readOnly?: boolean;
  /**
   * 块级评论入口（团队协作 §5.1，P1）：评论是旁注不是写动作——comment 档
   * 及以上都有，**不受 readOnly 连坐**（接收者也要能锚定评论到块）。
   */
  canComment?: boolean;
  onComment?: () => void;
  /**
   * 只读面就地评论：点块旁 💬 直接在块旁弹输入浮层，不用跳到评论栏底部。
   * draft 是块级锚点（kind + 块指纹 + hint），不再依赖 span 下标。
   */
  quickComment?: {
    draft: CommentAnchorDraft;
    mentionOptions: Array<{ id: string; label: string }>;
    onPost: (
      body: string,
      mentions: string[],
      draft: CommentAnchorDraft,
    ) => Promise<void>;
  };
  /**
   * 块旁淡显行（§5.1）：锚定到这块的未解决评论前几条，小字弱化不喧宾。
   * "旁注"要让人不点开面板也看得见讨论在进行——但视觉分量必须低于正文。
   */
  inlineComments?: Array<{ id: string; author: string; body: string; moved: boolean }>;
  /** 点淡显行 / "还有 N 条"时打开评论面板（有 canComment 才传）。 */
  onOpenComments?: () => void;
  /** 这一块正在被拖（半透明，给"拿起来"的反馈）。 */
  dragging?: boolean;
  /** drop 指示线落在这块的哪一侧（拖拽经过时）。 */
  dropLine?: "top" | "bottom" | null;
  /** 拖拽事件组（P1 §6.2）：逻辑在 DocEditor，块只负责渲染与转发。 */
  onDragStartBlock?: () => void;
  onDragEndBlock?: () => void;
  onDragOverBlock?: (event: DragEvent<HTMLDivElement>) => void;
  onDropOnBlock?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [insertOpen, setInsertOpen] = useState(false);
  /** 就地评论浮层：打开时冻结指针位置，避免鼠标在浮层里移动把输入框拖走。 */
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerTop, setComposerTop] = useState<number | null>(null);
  const [hoverTop, setHoverTop] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const canEdit = editableProps(block) !== null;

  // 插入围栏块 → 直接进入编辑：用户的下一步一定是改数据，不该让他再找一次铅笔。
  useEffect(() => {
    if (!autoEdit) return;
    setEditing(true);
    onAutoEditHandled?.();
  }, [autoEdit, onAutoEditHandled]);

  useEffect(() => {
    if (!flash) return;
    rootRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [flash]);

  // 浮层的两个出口：Esc、点面板与工具条之外。
  useEffect(() => {
    if (!editing) return;

    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setEditing(false);
    }
    function onPointerDown(event: MouseEvent) {
      const node = event.target as Node;
      if (panelRef.current?.contains(node)) return;
      // 工具条里的按钮自己负责开关，别在这里抢着关掉。
      if (rootRef.current?.querySelector("[data-block-toolbar]")?.contains(node)) return;
      setEditing(false);
    }

    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [editing]);

  function toggleEditing() {
    // 长块：工具条可能还停在视口里，而块顶早就滚出去了。面板锚在块顶，
    // 不先对齐就"点了没反应"。
    if (!editing && (rootRef.current?.getBoundingClientRect().top ?? 0) < 64) {
      rootRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    }
    setEditing((value) => !value);
  }

  const dndProps = !readOnly && onDragOverBlock
    ? {
        onDragOver: (event: DragEvent<HTMLDivElement>) => {
          event.preventDefault();
          onDragOverBlock(event);
        },
        onDrop: (event: DragEvent<HTMLDivElement>) => {
          event.preventDefault();
          onDropOnBlock?.();
        },
      }
    : {};

  return (
    <div
      ref={rootRef}
      data-doc-block={block.id}
      className={`group/docblock relative scroll-mt-20 break-inside-avoid rounded-lg transition ${
        flash ? "ring-2 ring-brand/50 ring-offset-2 ring-offset-background" : ""
      } ${dragging ? "opacity-40" : ""}`}
      onMouseMove={
        readOnly && canComment && !composerOpen
          ? (event) => {
              const rect = rootRef.current?.getBoundingClientRect();
              if (!rect) return;
              const y = event.clientY - rect.top;
              // 6px 阈值：既让按钮跟着指针走，又不至于每移动一像素都重渲染。
              setHoverTop((prev) => (prev === null || Math.abs(prev - y) >= 6 ? y : prev));
            }
          : undefined
      }
      onMouseLeave={readOnly && canComment ? () => setHoverTop(null) : undefined}
      {...dndProps}
    >
      <BlockScheduler block={block} />

      {/* drop 指示线：落在上半 / 下半的边界，2px 品牌色横条（颜色走 --brand）。 */}
      {dropLine ? (
        <div
          aria-hidden
          className={`pointer-events-none absolute left-0 right-0 z-10 h-0.5 rounded-full bg-brand/70 ${
            dropLine === "top" ? "-top-1" : "-bottom-1"
          }`}
        />
      ) : null}

      {/* 块右侧旁注评论列（§5.1"旁注"形态）：绝对定位在块内容右外侧——
          主内容列 max-w-3xl（768px），xl 屏（≥1280px）两侧各留 ~230px 空白，
          15rem 旁注列刚好放得下；更窄的屏旁注隐藏（面板里看全量）。
          淡显三件套：11px 小字 + 低对比 + 左侧细条；pointer-events 穿透，
          只有评论行本身可点。前 2 条 + 折叠计数；不参与打印、不进 a11y 树主线。 */}
      {inlineComments && inlineComments.length > 0 ? (
        <aside
          aria-label="这一块的评论"
          className="pointer-events-none absolute left-full top-0 z-10 ml-3 hidden w-60 xl:block print:hidden"
        >
          <div className="space-y-0.5 border-l-2 border-foreground/[0.08] pl-2.5 text-2xs leading-relaxed text-muted-foreground/80">
            {inlineComments.slice(0, 2).map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={onOpenComments}
                disabled={!onOpenComments}
                title={`${c.author}：${c.body}`}
                className="pointer-events-auto block max-w-full truncate text-left transition disabled:cursor-default hover:text-foreground"
              >
                <span className={c.moved ? "italic" : undefined}>
                  {c.author}
                  {c.moved ? "（已移动）" : ""}：
                </span>
                {c.body}
              </button>
            ))}
            {inlineComments.length > 2 && onOpenComments ? (
              <button
                type="button"
                onClick={onOpenComments}
                className="pointer-events-auto block transition hover:text-foreground"
              >
                还有 {inlineComments.length - 2} 条评论…
              </button>
            ) : null}
          </div>
        </aside>
      ) : null}

      {/* 只读接收者的评论泡：跟着指针在块的右侧页边浮动，点开就地输入。
          之前固定在块顶（top-1），长块 / 图片块要评论下半部分时得回到块顶。 */}
      {readOnly && canComment && (onComment || quickComment) ? (
        <button
          type="button"
          onClick={() => {
            if (quickComment) {
              setComposerTop(hoverTop);
              setComposerOpen(true);
            } else {
              onComment?.();
            }
          }}
          title="评论这一段"
          aria-label="评论这一段"
          style={{ top: hoverTop === null ? 4 : Math.max(4, hoverTop - 14) }}
          className="pointer-events-none absolute right-1 z-20 rounded-md border border-foreground/12 bg-card/95 p-0.5 shadow-panel transition group-hover/docblock:pointer-events-auto group-hover/docblock:opacity-100 focus-visible:opacity-100 print:hidden opacity-0"
        >
          <MessageSquare className="size-3.5 text-muted-foreground" />
        </button>
      ) : null}

      {/* 就地评论浮层：贴着这一块的右侧弹出，发表后自动收起。 */}
      {quickComment && composerOpen ? (
        <InlineCommentComposer
          placement={{ mode: "absolute", top: composerTop === null ? 32 : Math.max(32, composerTop + 18) }}
          anchor={{
            label: quickComment.draft.blockKind
              ? kindLabel(quickComment.draft.blockKind)
              : null,
            ...(quickComment.draft.quote ? { quote: quickComment.draft.quote } : {}),
          }}
          mentionOptions={quickComment.mentionOptions}
          onSubmit={(body, mentions) =>
            quickComment.onPost(body, mentions, quickComment.draft)
          }
          onClose={() => setComposerOpen(false)}
        />
      ) : null}

      {/* 只读视角（view/comment 接收者）不渲染操作条：连 hover 都不出现，
          编辑面板自然永不打开。工具条整体条件渲染而非逐按钮 disabled——
          没有写权限时按钮全是死键，藏掉比灰掉干净。
          没有 backdrop-blur：`backdrop-filter` 会成为 fixed 子元素的包含块，
          菜单那层铺满视口的遮罩就会塌成工具条大小，点外面关不掉。 */}
      {!readOnly ? (
      <div
        data-block-toolbar
        className={`pointer-events-none absolute right-1 top-1 flex items-center gap-0.5 rounded-md border border-foreground/12 bg-card/95 p-0.5 shadow-panel transition group-hover/docblock:pointer-events-auto group-hover/docblock:opacity-100 group-focus-within/docblock:pointer-events-auto group-focus-within/docblock:opacity-100 print:hidden ${
          editing || insertOpen ? "pointer-events-auto opacity-100" : "opacity-0"
        }`}
      >
        {/* 拖拽 handle（P1 §6.2）：button 自带键盘焦点，但拖拽本身只能指针操作——
            键盘用户仍有 Tab 序可及的其它入口（面板里改内容），排序是指针增强。 */}
        {onDragStartBlock ? (
          <button
            type="button"
            draggable
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", block.id);
              onDragStartBlock();
            }}
            onDragEnd={onDragEndBlock}
            title="拖拽排序"
            aria-label="拖拽排序这一块"
            className="inline-flex size-6 cursor-grab items-center justify-center rounded text-muted-foreground transition hover:bg-muted hover:text-foreground active:cursor-grabbing"
          >
            <GripVertical className="size-3" />
          </button>
        ) : null}

        {canEdit ? (
          <ToolButton
            label={editing ? "收起编辑" : "编辑这个块"}
            onClick={toggleEditing}
            active={editing}
          >
            <Pencil className="size-3" />
          </ToolButton>
        ) : null}

        {canComment && onComment ? (
          <ToolButton label="评论这一块" onClick={onComment}>
            <MessageSquare className="size-3" />
          </ToolButton>
        ) : null}

        <InsertBlockMenu
          compact
          align="right"
          label="在这下方插入块"
          open={insertOpen}
          onOpenChange={setInsertOpen}
          onPick={onInsertBelow}
        />

        <ToolButton label="删除这一块" danger onClick={onDelete}>
          <Trash2 className="size-3" />
        </ToolButton>
      </div>
      ) : null}

      {editing ? (
        <div
          ref={panelRef}
          className="panel-pop absolute right-0 top-9 z-30 max-h-[min(70vh,32rem)] w-[min(22rem,calc(100vw-2.5rem))] overflow-y-auto overscroll-contain rounded-xl border border-foreground/12 bg-card shadow-panel-lg"
        >
          <BlockEditPanel
            variant="popover"
            block={block}
            onClose={() => setEditing(false)}
            onSave={(props) => onPatch(block.id, props)}
          />
        </div>
      ) : null}
    </div>
  );
}

function ToolButton({
  label,
  onClick,
  disabled,
  active,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex size-6 cursor-pointer items-center justify-center rounded transition disabled:cursor-not-allowed disabled:opacity-30 ${
        active
          ? "bg-foreground/[0.08] text-foreground"
          : danger
            ? "text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            : "text-muted-foreground hover:bg-muted hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}
