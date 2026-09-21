"use client";

import { useMemo } from "react";
import { ArrowDown, ArrowUp, MousePointerClick, Trash2 } from "lucide-react";

import type { Artifact } from "@/lib/artifacts/types";
import { getBlock } from "@/lib/extensions/registry";
import { zodToFields } from "@/lib/schema/inspector-fields";
import { cn } from "@/lib/utils";

import { FieldControl } from "./FieldControl";

/**
 * 检视器：编辑当前选中区块的属性。
 *
 * 表单不是写死的——从 BlockSpec.schema（Zod）里派生（见 lib/schema/inspector-fields.ts）。
 * 这意味着任何一个第三方扩展区块，只要带了 schema，就能立刻获得完整的属性编辑能力，
 * 框架侧零改动。
 *
 * 属性修改走"字段级 patch"：只改用户正在编辑的那个 key，
 * 其余字段保持原引用，配合 iframe Portal 渲染可以做到最小化重绘。
 */
export function Inspector({
  artifact,
  selectedId,
  onChangeProps,
  onRemove,
  onMove,
}: {
  artifact: Artifact;
  selectedId: string | null;
  onChangeProps: (nodeId: string, patch: Record<string, unknown>) => void;
  onRemove: (nodeId: string) => void;
  onMove: (nodeId: string, direction: -1 | 1) => void;
}) {
  const index = artifact.blocks.findIndex((b) => b.id === selectedId);
  const node = index >= 0 ? artifact.blocks[index] : null;
  const spec = node ? getBlock(node.kind) : undefined;

  const fields = useMemo(() => {
    if (!spec) return [];
    return zodToFields(spec.schema);
  }, [spec]);

  if (!node) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <span className="inline-flex size-11 items-center justify-center rounded-xl border border-foreground/10 bg-card text-muted-foreground shadow-panel">
          <MousePointerClick className="size-5" />
        </span>
        <p className="text-sm text-muted-foreground">
          点击预览中的区块，或从上方区块列表里选一个
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {/* 区块标识条 */}
      <div className="panel-header-surface shrink-0 border-b border-foreground/[0.07] px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-medium text-foreground">
                {spec?.label ?? node.kind}
              </span>
              <code className="shrink-0 rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {node.kind}
              </code>
            </div>
            {spec?.description ? (
              <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                {spec.description}
              </p>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <IconAction
              label="上移"
              disabled={index === 0}
              onClick={() => onMove(node.id, -1)}
            >
              <ArrowUp className="size-3.5" />
            </IconAction>
            <IconAction
              label="下移"
              disabled={index === artifact.blocks.length - 1}
              onClick={() => onMove(node.id, 1)}
            >
              <ArrowDown className="size-3.5" />
            </IconAction>
            <IconAction
              label="删除区块"
              danger
              onClick={() => onRemove(node.id)}
            >
              <Trash2 className="size-3.5" />
            </IconAction>
          </div>
        </div>
      </div>

      {/* 字段表单 */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {fields.length === 0 ? (
          <p className="rounded-lg border border-dashed border-foreground/15 p-4 text-xs leading-relaxed text-muted-foreground">
            这个区块没有声明 Zod schema，因此无法自动生成表单。
            为它的 BlockSpec 补上 <code className="font-mono">schema</code> 即可获得属性编辑能力。
          </p>
        ) : (
          fields.map((field) => (
            <FieldControl
              key={field.key}
              field={field}
              value={(node.props as Record<string, unknown>)[field.key]}
              onChange={(next) => onChangeProps(node.id, { [field.key]: next })}
            />
          ))
        )}
      </div>

      {/* 底部：节点元信息。调试扩展区块时能一眼看到 id，省去翻控制台。 */}
      <div className="shrink-0 border-t border-foreground/[0.07] px-4 py-2">
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>
            第 {index + 1} / {artifact.blocks.length} 个区块
          </span>
          <code className="font-mono">{node.id}</code>
        </div>
      </div>
    </div>
  );
}

function IconAction({
  label,
  onClick,
  disabled,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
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
      className={cn(
        "inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition",
        disabled
          ? "cursor-not-allowed opacity-40"
          : danger
            ? "hover:bg-destructive/10 hover:text-destructive"
            : "hover:bg-accent hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
