"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, MessageSquare, Pencil, Trash2 } from "lucide-react";

import { BlockScheduler } from "@/components/render/BlockScheduler";
import { BlockEditPanel } from "@/components/render/BlockEditPanel";
import { editableProps } from "@/lib/chat/block-patch";
import type { ParsedBlock } from "@/lib/chat/blocks-parser";
import type { InsertableBlock } from "@/lib/documents/serialize";

import { InsertBlockMenu } from "./InsertBlockMenu";

/**
 * 文档里的一个块：渲染 + 悬浮操作条（编辑 / 在下方插入 / 上移 / 下移 / 删除）。
 *
 * 与对话里的 `ChatBlock` 长得像但**不做同一件事**：
 *   - 对话里的操作条还会"转工件 / 存为文档"，文档里不需要（它已经是文档了）；
 *   - 文档里的操作条多了"在下方插入"与"上移 / 下移"，那是"重排"的入口。
 *
 * 编辑面板从 P2 起是**锚在块上的浮层**，不是流内元素：
 * 之前跟在块内容末尾，markdown 长文的面板会沉到几百像素之外、看起来像"停在下一块上"，
 * 而且会把后面的块往下推。浮层只覆盖、不占位。
 *
 * 删除不再 confirm：P2 给了 5 秒撤销（`DocEditor` 底部的 toast），
 * 弹确认框问一次、点掉之后仍然不可恢复，是两头都不讨好。
 */
export function DocBlock({
  block,
  canMoveUp,
  canMoveDown,
  onMove,
  onDelete,
  onPatch,
  onInsertBelow,
  flash = false,
  autoEdit = false,
  onAutoEditHandled,
  readOnly = false,
  canComment = false,
  onComment,
  inlineComments,
  onOpenComments,
}: {
  block: ParsedBlock;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMove: (direction: -1 | 1) => void;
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
   * 操作条（编辑/插入/移动/删除）不渲染——块退化为纯阅读视图。
   */
  readOnly?: boolean;
  /**
   * 块级评论入口（团队协作 §5.1，P1）：评论是旁注不是写动作——comment 档
   * 及以上都有，**不受 readOnly 连坐**（接收者也要能锚定评论到块）。
   */
  canComment?: boolean;
  onComment?: () => void;
  /**
   * 块旁淡显行（§5.1）：锚定到这块的未解决评论前几条，小字弱化不喧宾。
   * "旁注"要让人不点开面板也看得见讨论在进行——但视觉分量必须低于正文。
   */
  inlineComments?: Array<{ id: string; author: string; body: string; moved: boolean }>;
  /** 点淡显行 / "还有 N 条"时打开评论面板（有 canComment 才传）。 */
  onOpenComments?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [insertOpen, setInsertOpen] = useState(false);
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

  return (
    <div
      ref={rootRef}
      data-doc-block={block.id}
      className={`group/docblock relative scroll-mt-20 break-inside-avoid rounded-lg transition ${
        flash ? "ring-2 ring-brand/50 ring-offset-2 ring-offset-background" : ""
      }`}
    >
      <BlockScheduler block={block} />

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
          <div className="space-y-0.5 border-l-2 border-foreground/[0.08] pl-2.5 text-[11px] leading-relaxed text-muted-foreground/80">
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

      {/* 只读接收者的评论泡：唯一的悬浮控件（评论是旁注不是写动作）。 */}
      {readOnly && canComment && onComment ? (
        <button
          type="button"
          onClick={onComment}
          title="评论这一块"
          aria-label="评论这一块"
          className="pointer-events-none absolute right-1 top-1 rounded-md border border-foreground/12 bg-card/95 p-0.5 shadow-panel transition group-hover/docblock:pointer-events-auto group-hover/docblock:opacity-100 print:hidden opacity-0"
        >
          <MessageSquare className="size-3.5 text-muted-foreground" />
        </button>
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

        <ToolButton label="上移" onClick={() => onMove(-1)} disabled={!canMoveUp}>
          <ArrowUp className="size-3" />
        </ToolButton>
        <ToolButton label="下移" onClick={() => onMove(1)} disabled={!canMoveDown}>
          <ArrowDown className="size-3" />
        </ToolButton>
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
