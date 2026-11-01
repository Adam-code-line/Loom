"use client";

import type { CanvasBlockT, CanvasOp } from "@/lib/chat/blocks-schema";

/**
 * 画布块渲染器：把 ops 指令列表渲染成 SVG。
 *
 *   - 指令类型：rect / circle / line / text / arrow
 *   - 坐标原点在左上，单位 px；width / height 决定 viewBox
 *   - 颜色：模型给了 fill / stroke 就用模型的（可以写 CSS 变量，见提示词那一节）；
 *     没给时才用下面的默认值——中性灰，取自 `lib/theme/tokens.ts` 的 `--chart-*`。
 *     **必须是变量**：以前写死 slate-900，深色模式下描边就等于隐形。
 *   - 主题色不放这里：保持画布"中性工具"的角色，让用户后续可以染色
 */
const DEFAULT_STROKE = "hsl(var(--chart-1, 222 47% 11%))";
const DEFAULT_LINE = "hsl(var(--chart-5, 213 27% 84%))";
const ARROW_COLOR = "hsl(var(--chart-2, 215 25% 27%))";

export function CanvasBlock({ block }: { block: CanvasBlockT }) {
  const { width = 640, height = 360, ops } = block;
  return (
    <div className="my-3 overflow-x-auto rounded-xl border border-foreground/10 bg-card p-2 shadow-panel">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full max-w-3xl">
        {ops.map((op, i) => renderOp(op, i))}
      </svg>
    </div>
  );
}

/**
 * 画一个图元。
 *
 * 颜色一律走 **style 而不是 SVG 属性**：默认值里带 `var(--chart-*)`，
 * 而 presentation attribute 对 var() 的支持并不可靠（内联 style 才是稳的）。
 * 模型自己给的 fill / stroke 也照样生效——它可以直接写 CSS 变量。
 */
function renderOp(op: CanvasOp, key: number) {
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
            fill: op.fill ?? "none",
            stroke: op.stroke ?? DEFAULT_STROKE,
          }}
          strokeWidth="1"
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
            fill: op.fill ?? "none",
            stroke: op.stroke ?? DEFAULT_STROKE,
          }}
          strokeWidth="1"
        />
      );
    case "line":
      return (
        <line
          key={key}
          x1={op.x1}
          y1={op.y1}
          x2={op.x2}
          y2={op.y2}
          style={{ stroke: op.stroke ?? DEFAULT_LINE }}
          strokeWidth="1"
        />
      );
    case "text":
      return (
        <text
          key={key}
          x={op.x}
          y={op.y}
          fontSize={op.size}
          style={{ fill: op.fill ?? DEFAULT_STROKE }}
          fontFamily="Inter, sans-serif"
        >
          {op.text}
        </text>
      );
    case "arrow": {
      const head = arrowHead(op.x1, op.y1, op.x2, op.y2, 8);
      const color = op.stroke ?? ARROW_COLOR;
      return (
        <g key={key}>
          <line
            x1={op.x1}
            y1={op.y1}
            x2={op.x2}
            y2={op.y2}
            style={{ stroke: color }}
            strokeWidth="1.5"
          />
          <polygon points={head} style={{ fill: color }} />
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