"use client";

import type { CustomBlockEditorProps } from "@/lib/extensions/types";

/**
 * canvas 的自定义编辑器（docs/块编辑方案.md §3，P1）：文字标注列表。
 *
 * canvas 的文字散在 ops 数组的每条 text 图元里，自动表单只能把它退化成
 * 一坨 JSON。这里把所有 text 图元**聚合**成一个列表——每行：原文输入框 +
 * 字号 + 颜色，用户改的是"这句话"，而不是"第 N 条指令的 JSON"。
 *
 * 边界（方案 §7）：只编辑正交字段（文字/字号/颜色）；坐标与增删图元
 * 不出现——那是结构修改，走追问（AI 重算 ops 后几何关系依然连贯）。
 * 坐标字段原样保留在 op 上不动，保存时整组 ops 经面板的 safeParse + diff
 * 写回，schema 校验兜底照常生效。
 */
export function CanvasAnnotationsEditor({ draft, setField }: CustomBlockEditorProps) {
  const ops = Array.isArray(draft.ops) ? (draft.ops as Record<string, unknown>[]) : [];
  const textIdx = ops.reduce<number[]>((acc, op, i) => {
    if (op?.op === "text") acc.push(i);
    return acc;
  }, []);

  function patchText(at: number, patch: Record<string, unknown>) {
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

      {textIdx.length === 0 ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          这个画布没有文字标注。
        </p>
      ) : (
        <div className="space-y-2">
          {textIdx.map((idx) => {
            const op = ops[idx] as { text?: unknown; size?: unknown; fill?: unknown };
            return (
              <div
                key={idx}
                className="rounded-lg border border-foreground/10 bg-foreground/[0.02] p-2"
              >
                <input
                  type="text"
                  value={typeof op.text === "string" ? op.text : ""}
                  onChange={(e) => patchText(idx, { text: e.target.value })}
                  placeholder="标注文字"
                  className="w-full rounded-md border border-foreground/12 bg-background px-2 py-1 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-foreground/30"
                />
                <div className="mt-1.5 flex items-center gap-2">
                  <NumberBox
                    label="字号"
                    value={op.size}
                    onChange={(v) => patchText(idx, { size: v })}
                  />
                  <label className="flex min-w-0 flex-1 items-center gap-1 text-[11px] text-muted-foreground">
                    颜色
                    <input
                      type="text"
                      value={typeof op.fill === "string" ? op.fill : ""}
                      onChange={(e) => patchText(idx, { fill: e.target.value })}
                      placeholder="brand / #1e5a8a / var(--chart-1)"
                      className="w-full min-w-0 rounded-md border border-foreground/12 bg-background px-2 py-1 font-mono text-[11px] text-foreground outline-none transition placeholder:text-muted-foreground focus:border-foreground/30"
                    />
                  </label>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        方块/线条的位置与增删是结构修改——用块工具条的「追问」让 AI 重画，
        箭头与节点的几何关系不会断。
      </p>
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
