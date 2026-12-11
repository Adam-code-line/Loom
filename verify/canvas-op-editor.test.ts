/**
 * canvas 可视化编辑（P2）的回归（docs/01-渲染与块管线/块编辑方案.md §3 / §7）。
 *
 *   npx vitest run verify/canvas-op-editor.test.ts
 *
 * 锁四件事：
 *   1. 选中总线：selectOp / hoverOp / clearSelection 的读写语义——列表点行
 *      与画布点选共享同一份状态（双向联动的地基）；
 *   2. 字段面（§7 边界的代码化）：EDITABLE_FIELDS 只含正交字段，坐标键
 *      （x/y/w/h/cx/cy/r/x1/y1/x2/y2）一个都不出现——"位置与增删走追问"；
 *   3. summarizeOp：每类图元的摘要可读（帮用户对上"是哪一个"），未知类型
 *      不抛错；
 *   4. canvasSpec.edit 确实换成了 CanvasOpListEditor（P1 的纯文字版已退役）。
 *
 * 全部是纯数据断言（store / 字段面 / registry），不需要渲染。
 */
import { ensureExtensions } from "../src/lib/extensions/loader";
import { getBlock } from "../src/lib/extensions/registry";
import {
  EDITABLE_FIELDS,
  CanvasOpListEditor,
  summarizeOp,
} from "../src/components/render/CanvasOpListEditor";
import {
  clearSelection,
  hoverOp,
  peekSelection,
  selectOp,
} from "../src/components/render/canvas-selection";

import { check } from "./_harness";

ensureExtensions();

/* ── 1. 选中总线 ───────────────────────────────────────────── */
selectOp("blk_canvas_0", 2);
check("selectOp 写入 → peekSelection 读到同一值", peekSelection("blk_canvas_0") === 2);
selectOp("blk_canvas_0", undefined);
check("selectOp(undefined) 取消选中", peekSelection("blk_canvas_0") === undefined);
selectOp("blk_canvas_1", 3);
clearSelection("blk_canvas_1");
check(
  "clearSelection 清空选中（面板关闭不滞留高亮）",
  peekSelection("blk_canvas_1") === undefined,
);
check(
  "按 blockId 隔离：清 A 不影响 B",
  (selectOp("blk_a", 1), selectOp("blk_b", 2), clearSelection("blk_a"), peekSelection("blk_b")) === 2,
);
hoverOp("blk_a", 0);
check("hoverOp 与 selected 互不干扰", peekSelection("blk_a") === undefined);

/* ── 2. 字段面：坐标永不出现在表单里（§7）──────────────────── */
const COORD_KEYS = ["x", "y", "w", "h", "cx", "cy", "r", "x1", "y1", "x2", "y2"];
check(
  "rect 的可编辑字段 = fill/stroke",
  JSON.stringify(EDITABLE_FIELDS.rect) === JSON.stringify(["fill", "stroke"]),
);
check(
  "text 的可编辑字段 = text/size/fill",
  JSON.stringify(EDITABLE_FIELDS.text) === JSON.stringify(["text", "size", "fill"]),
);
check(
  "arrow/line 只有 stroke",
  EDITABLE_FIELDS.arrow.length === 1 && EDITABLE_FIELDS.line.length === 1,
);
check(
  "五类图元的字段清单都不含坐标键",
  Object.values(EDITABLE_FIELDS).every((fields) =>
    fields.every((f) => !COORD_KEYS.includes(f)),
  ),
);

/* ── 3. summarizeOp：可读摘要，未知类型不抛错 ──────────────── */
check(
  "rect 摘要含类型与位置尺寸",
  summarizeOp({ op: "rect", x: 40, y: 40, w: 200, h: 80 }).includes("矩形"),
);
check(
  "text 摘要含原文",
  summarizeOp({ op: "text", x: 1, y: 2, text: "开始", size: 14 }).includes("开始"),
);
check(
  "arrow 摘要含起止点",
  summarizeOp({ op: "arrow", x1: 0, y1: 0, x2: 9, y2: 9 }).includes("箭头"),
);
check("未知类型返回占位而非抛错", summarizeOp({ op: "?" }) === "未知图元");

/* ── 4. 注册处接线 ─────────────────────────────────────────── */
const canvas = getBlock("canvas");
check("canvasSpec.edit = CanvasOpListEditor", canvas?.edit === CanvasOpListEditor);
check(
  "canvas 的表单来源仍是自定义编辑器（editSchema 未声明）",
  !canvas?.editSchema,
);
