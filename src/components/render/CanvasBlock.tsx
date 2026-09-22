"use client";

import type { CanvasBlockT, CanvasOp } from "@/lib/chat/blocks-schema";
import { NEUTRAL_HEX } from "@/lib/theme/tokens";

/**
 * 画布块渲染器：把 ops 指令列表渲染成 SVG。
 *
 *   - 指令类型：rect / circle / line / text / arrow
 *   - 坐标原点在左上，单位 px；width / height 决定 viewBox
 *   - 颜色：默认中性灰（slate-200 ~ slate-900），箭头用 slate-700；
 *     灰阶取自 `lib/theme/tokens.ts` 的 `NEUTRAL_HEX`，不在渲染器里写色值
 *   - 主题色不放这里：保持画布"中性工具"的角色，让用户后续可以染色
 */
const DEFAULT_STROKE = NEUTRAL_HEX[900];
const DEFAULT_LINE = NEUTRAL_HEX[300];
const ARROW_COLOR = NEUTRAL_HEX[700];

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
          fill={op.fill ?? "none"}
          stroke={op.stroke ?? DEFAULT_STROKE}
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
          fill={op.fill ?? "none"}
          stroke={op.stroke ?? DEFAULT_STROKE}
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
          stroke={op.stroke ?? DEFAULT_LINE}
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
          fill={op.fill ?? DEFAULT_STROKE}
          fontFamily="Inter, sans-serif"
        >
          {op.text}
        </text>
      );
    case "arrow": {
      const head = arrowHead(op.x1, op.y1, op.x2, op.y2, 8);
      return (
        <g key={key}>
          <line
            x1={op.x1}
            y1={op.y1}
            x2={op.x2}
            y2={op.y2}
            stroke={op.stroke ?? ARROW_COLOR}
            strokeWidth="1.5"
          />
          <polygon points={head} fill={op.stroke ?? ARROW_COLOR} />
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