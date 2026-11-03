"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Pencil, Trash2 } from "lucide-react";

import { BlockScheduler } from "@/components/render/BlockScheduler";
import { BlockEditPanel } from "@/components/render/BlockEditPanel";
import { editableProps } from "@/lib/chat/block-patch";
import type { ParsedBlock } from "@/lib/chat/blocks-parser";

/**
 * 文档里的一个块：渲染 + 悬浮操作条（编辑 / 上移 / 下移 / 删除）。
 *
 * 与对话里的 `ChatBlock` 长得像但**不做同一件事**：
 *   - 对话里的操作条还会"转工件 / 存为文档"，文档里不需要（它已经是文档了）；
 *   - 文档里的操作条多了"上移 / 下移"，那是"重排"需求的入口。
 * 编辑面板本身是共用的 `render/BlockEditPanel`，所以两边的表单永远一致。
 *
 * 删除用原生 confirm：P1 还没有版本历史（P2），删掉一块就真没了。
 * 等 §12.5 的"版本 + diff"落地后，这里应该换成"删了还能撤回"的提示。
 */
export function DocBlock({
  block,
  canMoveUp,
  canMoveDown,
  onMove,
  onDelete,
  onPatch,
}: {
  block: ParsedBlock;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMove: (direction: -1 | 1) => void;
  onDelete: () => void;
  onPatch: (blockId: string, props: Record<string, unknown>) => void;
}) {
  const [editing, setEditing] = useState(false);
  const canEdit = editableProps(block) !== null;

  return (
    <div className="group/docblock relative">
      <BlockScheduler block={block} />

      <div className="pointer-events-none absolute right-2 top-2 flex items-center gap-0.5 rounded-md border border-foreground/12 bg-card/95 p-0.5 opacity-0 shadow-panel backdrop-blur-sm transition group-hover/docblock:pointer-events-auto group-hover/docblock:opacity-100 group-focus-within/docblock:pointer-events-auto group-focus-within/docblock:opacity-100">
        {canEdit ? (
          <ToolButton
            label={editing ? "收起编辑" : "编辑这个块"}
            onClick={() => setEditing((v) => !v)}
            active={editing}
          >
            <Pencil className="size-3" />
          </ToolButton>
        ) : null}
        <ToolButton label="上移" onClick={() => onMove(-1)} disabled={!canMoveUp}>
          <ArrowUp className="size-3" />
        </ToolButton>
        <ToolButton label="下移" onClick={() => onMove(1)} disabled={!canMoveDown}>
          <ArrowDown className="size-3" />
        </ToolButton>
        <ToolButton
          label="删除这一块"
          danger
          onClick={() => {
            // 删除会改原文，给一次确认：P1 没有版本历史可以回滚。
            if (window.confirm("删除这一块？删掉的内容不会保留。")) onDelete();
          }}
        >
          <Trash2 className="size-3" />
        </ToolButton>
      </div>

      {editing ? (
        <BlockEditPanel
          block={block}
          onClose={() => setEditing(false)}
          onSave={(props) => onPatch(block.id, props)}
        />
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
  children: React.ReactNode;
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
