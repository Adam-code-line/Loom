"use client";

import type { CanvasBlockT, CanvasOp } from "@/lib/chat/blocks-schema";
import { normalizeColor } from "@/lib/chat/canvas-color";
import { parseBlockKindPref, userPaletteHex } from "@/lib/preferences/block-defaults";
import { blockPrefScope, usePref } from "@/lib/preferences/store";
import { useCanvasSelection } from "./canvas-selection";

/**
 * 画布块渲染器：把 ops 指令列表渲染成 SVG。
 *
 *   - 指令类型：rect / circle / line / text / arrow
 *   - 坐标原点在左上，单位 px；width / height 决定 viewBox
 *   - 颜色：模型给了 fill / stroke 就用模型的（可以写 CSS 变量，见提示词那一节），
 *     但会先过 `normalizeColor`——模型最常写死黑白、或用只属于页面区块的
 *     `--loom-*` 变量，这两类值必须归一化，否则画布会变成黑块（归一化规则与
 *     根因分析见 `lib/chat/canvas-color.ts`）。
 *   - 没给颜色时用下面的默认值，全部是**主文档真实存在的变量**，明暗模式自动翻转。
 *   - 主题色不放这里：保持画布"中性工具"的角色，让用户后续可以染色
 *
 * 交互（P2，docs/01-渲染与块管线/块编辑方案.md §3）：每个图元可点选、可悬停，选中/悬停态经
 * `canvas-selection` 总线与编辑面板的图元列表**双向同步**。点选只做"定位与
 * 高亮"，不做拖拽/坐标编辑——结构修改走追问（§7）。
 */
const DEFAULT_STROKE = "hsl(var(--chart-1, 222 47% 11%))";
const DEFAULT_LINE = "hsl(var(--chart-5, 213 27% 84%))";
const ARROW_COLOR = "hsl(var(--chart-2, 215 25% 27%))";
/** 节点填充（rect / circle）：--canvas-node 明暗两套，见 theme/tokens.ts。 */
const NODE_FILL = "hsl(var(--canvas-node))";
/** 文字：跟前景色走，任何底色上都由主题保证对比度。 */
const INK = "hsl(var(--foreground))";
/** 选中高亮：品牌色。画布里只有选中态用它，语义"你正选中这个图元"。 */
const SELECTED = "hsl(var(--ring))";

/**
 * 用户偏好的色板在本渲染器里的取法（块个性化方案 §4.1）：
 * 色板 hex 按序替换"没给颜色/颜色写坏时"的 fallback——palette[0] 接管
 * 节点填充、[1] 描边、[2] 连线、[3] 箭头；模型显式给出的合法 fill/stroke
 * 永远优先（fill-missing 语义，normalizeColor 只拦坏值）。
 * 结构偏好不在这走——结构是 AI 算出来的，唯一通路是提示词注入（§4.2）。
 */
interface CanvasPalette {
  fill: string;
  stroke: string;
  line: string;
  arrow: string;
}

function canvasPalette(prefRaw: Record<string, unknown> | undefined): CanvasPalette | null {
  const hexes = userPaletteHex(parseBlockKindPref(prefRaw));
  if (!hexes) return null;
  return {
    fill: hexes[0],
    stroke: hexes[1] ?? hexes[0],
    line: hexes[2] ?? hexes[0],
    arrow: hexes[3] ?? hexes[0],
  };
}

export function CanvasBlock({ block }: { block: CanvasBlockT }) {
  const { width = 640, height = 360, ops } = block;
  // 用户块偏好（selector 订阅）：色板接管 fallback 色；没设偏好用内置变量。
  const palette = canvasPalette(usePref(blockPrefScope("canvas")));
  const fb: CanvasPalette = palette ?? {
    fill: NODE_FILL,
    stroke: DEFAULT_STROKE,
    line: DEFAULT_LINE,
    arrow: ARROW_COLOR,
  };
  // component 块委托渲染的画布 payload 里没有 id（协议字段不进内容层），
  // 无处挂选中总线——降级为纯展示，不给交互。
  const selectable = typeof block.id === "string" && block.id.length > 0;
  const { selected, hover, selectOp, hoverOp } = useCanvasSelection(block.id ?? "");

  return (
    <div className="my-3 overflow-x-auto rounded-xl border border-foreground/10 bg-card p-2 shadow-panel">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full max-w-3xl select-none">
        {selectable ? (
          // 点空白处取消选中。fill=transparent 是合法绘制值，pointer-events 的
          // 默认 visiblePainted 会响应它；放在最底层，图元都画在它上面。
          <rect
            x={0}
            y={0}
            width={width}
            height={height}
            fill="transparent"
            onClick={() => selectOp(block.id, undefined)}
          />
        ) : null}
        {ops.map((op, i) =>
          renderOp(op, i, {
            interactive: selectable,
            mode: selected === i ? "selected" : hover === i ? "hover" : "idle",
            onSelect: () => selectOp(block.id, selected === i ? undefined : i),
            onHover: (on) => hoverOp(block.id, on ? i : undefined),
          }, fb),
        )}
      </svg>
    </div>
  );
}

/** 图元的交互上下文：是否可点、当前态、以及回调。 */
interface OpInteraction {
  interactive: boolean;
  mode: "idle" | "hover" | "selected";
  onSelect(): void;
  onHover(on: boolean): void;
}

/** 线条的命中加宽：1px 的线点不中，垫一条透明宽线专职接事件。 */
const HIT_WIDTH = 14;

function shapeWidth(mode: OpInteraction["mode"], base: number) {
  if (mode === "selected") return base * 2.5;
  if (mode === "hover") return base * 1.75;
  return base;
}

function handlers(it: OpInteraction) {
  if (!it.interactive) return {};
  return {
    onClick: it.onSelect,
    onMouseEnter: () => it.onHover(true),
    onMouseLeave: () => it.onHover(false),
  };
}

function cursor(it: OpInteraction) {
  return it.interactive ? ("pointer" as const) : undefined;
}

/**
 * 画一个图元。
 *
 * 颜色一律走 **style 而不是 SVG 属性**：默认值里带 `var(--chart-*)`，
 * 而 presentation attribute 对 var() 的支持并不可靠（内联 style 才是稳的）。
 * 模型给的 fill / stroke 经 normalizeColor 归一化后照样生效。
 * 选中态把描边/文字换成品牌色（几何一字不动——§7：点选只定位，不移动）。
 */
function renderOp(op: CanvasOp, key: number, it: OpInteraction, fb: CanvasPalette) {
  switch (op.op) {
    case "rect":
      return (
        <rect
          key={key}
          x={op.x}
          y={op.y}
          width={op.w}
          height={op.h}
          style={{
            fill: op.fill ? normalizeColor(op.fill, fb.fill) : "none",
            stroke: it.mode === "selected" ? SELECTED : op.stroke
              ? normalizeColor(op.stroke, fb.stroke)
              : fb.stroke,
            cursor: cursor(it),
          }}
          strokeWidth={shapeWidth(it.mode, 1)}
          {...handlers(it)}
        />
      );
    case "circle":
      return (
        <circle
          key={key}
          cx={op.cx}
          cy={op.cy}
          r={op.r}
          style={{
            fill: op.fill ? normalizeColor(op.fill, fb.fill) : "none",
            stroke: it.mode === "selected" ? SELECTED : op.stroke
              ? normalizeColor(op.stroke, fb.stroke)
              : fb.stroke,
            cursor: cursor(it),
          }}
          strokeWidth={shapeWidth(it.mode, 1)}
          {...handlers(it)}
        />
      );
    case "line":
      return (
        <g key={key}>
          <line
            x1={op.x1}
            y1={op.y1}
            x2={op.x2}
            y2={op.y2}
            style={{
              stroke: it.mode === "selected" ? SELECTED : op.stroke
                ? normalizeColor(op.stroke, fb.line)
                : fb.line,
              pointerEvents: "none",
            }}
            strokeWidth={shapeWidth(it.mode, 1)}
          />
          <line
            x1={op.x1}
            y1={op.y1}
            x2={op.x2}
            y2={op.y2}
            stroke="transparent"
            strokeWidth={HIT_WIDTH}
            style={{ pointerEvents: "stroke", cursor: cursor(it) }}
            {...handlers(it)}
          />
        </g>
      );
    case "text":
      return (
        <text
          key={key}
          x={op.x}
          y={op.y}
          fontSize={op.size}
          style={{
            fill: it.mode === "selected" ? SELECTED : op.fill
              ? normalizeColor(op.fill, INK)
              : fb.stroke,
            cursor: cursor(it),
          }}
          fontFamily="Inter, sans-serif"
          {...handlers(it)}
        >
          {op.text}
        </text>
      );
    case "arrow": {
      const head = arrowHead(op.x1, op.y1, op.x2, op.y2, 8);
      const color =
        it.mode === "selected"
          ? SELECTED
          : op.stroke
            ? normalizeColor(op.stroke, fb.arrow)
            : fb.arrow;
      return (
        <g key={key}>
          <line
            x1={op.x1}
            y1={op.y1}
            x2={op.x2}
            y2={op.y2}
            style={{ stroke: color, pointerEvents: "none" }}
            strokeWidth={shapeWidth(it.mode, 1.5)}
          />
          <polygon points={head} style={{ fill: color, pointerEvents: "none" }} />
          <line
            x1={op.x1}
            y1={op.y1}
            x2={op.x2}
            y2={op.y2}
            stroke="transparent"
            strokeWidth={HIT_WIDTH}
            style={{ pointerEvents: "stroke", cursor: cursor(it) }}
            {...handlers(it)}
          />
        </g>
      );
    }
    default:
      return null;
  }
}

/**
 * 在 (x2,y2) 处画一个朝向量方向的小三角。
 */
function arrowHead(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  size: number,
) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  return [
    [x2, y2],
    [x2 - ux * size + (px * size) / 2, y2 - uy * size + (py * size) / 2],
    [x2 - ux * size - (px * size) / 2, y2 - uy * size - (py * size) / 2],
  ]
    .map((p) => p.join(","))
    .join(" ");
}
