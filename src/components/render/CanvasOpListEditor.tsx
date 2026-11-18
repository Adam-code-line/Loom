"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { CustomBlockEditorProps } from "@/lib/extensions/types";
import { hoverOp, selectOp, useCanvasSelection } from "./canvas-selection";

/**
 * canvas 的自定义编辑器（docs/块编辑方案.md §3，P1 起步 / P2 完整）。
 *
 * canvas 的内容是 ops 指令数组（rect / circle / line / text / arrow 五类图元），
 * 自动表单只能把它退化成一坨 JSON。这里把 ops **按序展示成图元列表**：
 * 每行 = 类型徽章 + 摘要（含坐标信息，只读展示）；点行 = 选中该图元，
 * 与画布**双向联动**（画布点图元 → 这行展开；这行选中 → 画布品牌色高亮）。
 * 展开后按 op 类型出**正交字段**（文字/字号/填充/描边）——坐标字段永不出现在
 * 表单里（§7）：位置与增删是结构修改，走追问，AI 重算后几何关系依然连贯。
 *
 * 保存链路不变：整组 ops 经面板的 safeParse + diff 写回，schema 兜底照常生效；
 * 本组件只经 `setField("ops", 整组替换)` 改 draft。
 *
 * 选中态：有 blockId 走 `canvas-selection` 总线（与画布同步）；没有
 * （component 委托的画布渲染不了点选）退化为本地展开态。
 */

const TYPE_LABEL: Record<string, string> = {
  rect: "矩形",
  circle: "圆形",
  line: "线条",
  text: "文字",
  arrow: "箭头",
};

/** 各 op 类型允许就地编辑的正交字段——坐标键（x/y/w/h/cx/cy/r/x1/y1/x2/y2）
 *  一个都不出现；这是 §7 边界的代码化表达。 */
export const EDITABLE_FIELDS: Record<string, string[]> = {
  rect: ["fill", "stroke"],
  circle: ["fill", "stroke"],
  line: ["stroke"],
  text: ["text", "size", "fill"],
  arrow: ["stroke"],
};

/** 图元的一行摘要：类型 + 位置/尺寸（只读信息，帮用户对上"是哪一个"）。 */
export function summarizeOp(op: Record<string, unknown>): string {
  const n = (v: unknown) =>
    typeof v === "number" ? String(Math.round(v * 100) / 100) : "?";
  switch (op?.op) {
    case "rect":
      return `矩形 (${n(op.x)}, ${n(op.y)}) · ${n(op.w)}×${n(op.h)}`;
    case "circle":
      return `圆形 (${n(op.cx)}, ${n(op.cy)}) · r${n(op.r)}`;
    case "line":
      return `线条 (${n(op.x1)}, ${n(op.y1)}) → (${n(op.x2)}, ${n(op.y2)})`;
    case "text":
      return `文字「${typeof op.text === "string" ? op.text : ""}」`;
    case "arrow":
      return `箭头 (${n(op.x1)}, ${n(op.y1)}) → (${n(op.x2)}, ${n(op.y2)})`;
    default:
      return "未知图元";
  }
}

export function CanvasOpListEditor({ draft, setField, blockId }: CustomBlockEditorProps) {
  const ops = Array.isArray(draft.ops) ? (draft.ops as Record<string, unknown>[]) : [];
  // 选中态：有 blockId 走总线（与画布双向同步）；没有则退化为本地展开态。
  const bus = useCanvasSelection(blockId ?? "");
  const [local, setLocal] = useState<number | undefined>(undefined);
  const selected = blockId ? bus.selected : local;
  const setSelected = (i: number | undefined) =>
    blockId ? selectOp(blockId, i) : setLocal(i);

  function toggle(i: number) {
    setSelected(selected === i ? undefined : i);
  }

  // 选中行变化 → 把该行滚进可视区（画布点选定位到列表的另一半联动）。
  // 用 "nearest"：从列表点选时行本来就可见，不会产生多余滚动；从画布
  // 点选时才真正把面板滚过去。面板没打开时 ref 为空，自然 no-op。
  const rowRefs = useRef(new Map<number, HTMLDivElement>());
  useEffect(() => {
    if (selected === undefined) return;
    const row = rowRefs.current.get(selected);
    if (!row) return;
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    row.scrollIntoView({
      block: "nearest",
      behavior: reduceMotion ? "auto" : "smooth",
    });
  }, [selected]);

  function patchOp(at: number, patch: Record<string, unknown>) {
    // 浅拷贝替换该条 op，其余条目原样保留（坐标等一字不动）。
    const next = ops.map((op, i) => (i === at ? { ...op, ...patch } : op));
    setField("ops", next);
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <NumberBox
          label="宽"
          value={draft.width}
          onChange={(v) => setField("width", v)}
        />
        <NumberBox
          label="高"
          value={draft.height}
          onChange={(v) => setField("height", v)}
        />
      </div>

      {ops.length === 0 ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          这个画布还没有图元。
        </p>
      ) : (
        <div className="space-y-1.5">
          {ops.map((op, idx) => {
            const type = typeof op?.op === "string" ? op.op : "?";
            const isSelected = selected === idx;
            return (
              <div
                key={idx}
                ref={(el) => {
                  if (el) rowRefs.current.set(idx, el);
                  else rowRefs.current.delete(idx);
                }}
                onMouseEnter={() => blockId && hoverOp(blockId, idx)}
                onMouseLeave={() => blockId && hoverOp(blockId, undefined)}
              >
                <button
                  type="button"
                  onClick={() => toggle(idx)}
                  className={`flex w-full cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5 text-left text-xs transition ${
                    isSelected
                      ? "border-ring/60 bg-ring/10 text-foreground"
                      : "border-foreground/10 bg-foreground/[0.02] text-foreground hover:border-foreground/25"
                  }`}
                >
                  <span className="shrink-0 rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {TYPE_LABEL[type] ?? type}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {summarizeOp(op)}
                  </span>
                  <ChevronDown
                    className={`size-3 shrink-0 text-muted-foreground transition ${isSelected ? "rotate-180" : ""}`}
                  />
                </button>
                {isSelected ? (
                  <div className="mt-1 rounded-lg border border-foreground/10 bg-foreground/[0.02] p-2">
                    <OpFields op={op} onPatch={(patch) => patchOp(idx, patch)} />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        在画布上点图元也能选中对应的这一行。位置与增删图元是结构修改——用块工具条的
        「追问」让 AI 重画，箭头与节点的几何关系不会断。
      </p>
    </div>
  );
}

/**
 * 展开后的正交字段组。字段清单来自 EDITABLE_FIELDS（数据与 §7 边界单一来源），
 * 控件按字段名分配：text → 文本框、size → 数字、fill/stroke → 颜色输入。
 */
function OpFields({
  op,
  onPatch,
}: {
  op: Record<string, unknown>;
  onPatch(patch: Record<string, unknown>): void;
}) {
  const type = typeof op?.op === "string" ? op.op : "";
  const fields = EDITABLE_FIELDS[type] ?? [];
  return (
    <div className="space-y-2">
      {fields.map((key) => {
        if (key === "text") {
          return (
            <input
              key={key}
              type="text"
              value={typeof op.text === "string" ? op.text : ""}
              onChange={(e) => onPatch({ text: e.target.value })}
              placeholder="标注文字"
              className="w-full rounded-md border border-foreground/12 bg-background px-2 py-1 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-foreground/30"
            />
          );
        }
        if (key === "size") {
          return (
            <NumberBox
              key={key}
              label="字号"
              value={op.size}
              onChange={(v) => onPatch({ size: v })}
            />
          );
        }
        // fill / stroke：沿用"命名色 / hex / CSS 变量都合法"的取值约定，
        // 由渲染器的 normalizeColor 兜底归一化。
        const label = key === "fill" ? "填充" : "描边";
        return (
          <label
            key={key}
            className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground"
          >
            {label}
            <input
              type="text"
              value={typeof op[key] === "string" ? (op[key] as string) : ""}
              onChange={(e) => onPatch({ [key]: e.target.value })}
              placeholder="brand / #1e5a8a / var(--chart-1)"
              className="w-full min-w-0 rounded-md border border-foreground/12 bg-background px-2 py-1 font-mono text-[11px] text-foreground outline-none transition placeholder:text-muted-foreground focus:border-foreground/30"
            />
          </label>
        );
      })}
    </div>
  );
}

/** 窄数字输入：可选字段缺失显示空、清空写回 undefined（与 FieldControl 同语义）。 */
function NumberBox({
  label,
  value,
  onChange,
}: {
  label: string;
  value: unknown;
  onChange: (next: number | undefined) => void;
}) {
  const hasValue = typeof value === "number" && Number.isFinite(value);
  return (
    <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
      {label}
      <input
        type="number"
        value={hasValue ? value : ""}
        onChange={(e) => {
          if (e.target.value === "") {
            onChange(undefined);
            return;
          }
          const next = Number(e.target.value);
          onChange(Number.isFinite(next) ? next : undefined);
        }}
        className="w-16 rounded-md border border-foreground/12 bg-background px-2 py-1 text-xs text-foreground outline-none transition focus:border-foreground/30"
      />
    </label>
  );
}
