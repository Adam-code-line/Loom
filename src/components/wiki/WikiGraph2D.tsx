"use client";

import { forwardRef } from "react";
import ForceGraph2D from "react-force-graph-2d";

import type { GraphLink, GraphLinkType, GraphNode } from "@/lib/wiki/graph";
import { LABEL_ALL_MAX } from "./graph-constants";

/**
 * 2D 图谱画布壳。
 *
 * 为什么多这一层：`next/dynamic` 不能直接转发 ref（react-force-graph 的
 * zoomToFit 等指令式 API 靠 ref），这里用 forwardRef 包一层，父组件的
 * 惰性加载与指令式调用两不误。绘制逻辑（着色 / 悬停降透明 / 标签）也
 * 收在这里——父组件只管状态与数据。
 *
 * 注意：编排组件（WikiGraph.tsx）**不得**静态 import 本文件——顶部的
 * react-force-graph-2d 会在 SSR 求值时报 window is not defined。共享
 * 常量走 ./graph-constants.ts。
 */

export interface WikiGraph2DProps {
  width: number;
  height: number;
  graphData: {
    nodes: Array<GraphNode & { x?: number; y?: number }>;
    links: Array<GraphLink & Record<string, unknown>>;
  };
  colors: Record<string, string>;
  /** 悬停/聚焦节点的邻居集合；null 表示没有焦点（全部正常透明度）。 */
  neighbors: Set<string> | null;
  /** 主题视图：文档默认弱化，只有聚焦时才点亮（方案 §5.1）。 */
  weakDocs?: boolean;
  /** 小库全量标注：节点 ≤ LABEL_ALL_MAX 时每颗都写名字。 */
  showAllLabels: boolean;
  hovered: string | null;
  reducedMotion: boolean;
  onNodeClick: (node: { id?: string }) => void;
  onBackgroundClick: () => void;
  onNodeHover: (node: { id?: string } | null) => void;
}

const KIND_RADIUS: Record<GraphNode["kind"], number> = {
  topic: 10,
  synthesis: 7,
  index: 5.5,
  doc: 4,
  draft: 3,
  pending: 7,
  unfiled: 7,
};

/** 命中区比可见圆多出的屏幕像素余量：小圆在任何缩放下都点得中。 */
const HIT_PADDING_PX = 6;

const LINK_WIDTH: Record<GraphLinkType, number> = {
  "topic-link": 3,
  link: 2.5,
  cite: 2,
  "member-strong": 2,
  tag: 1,
  "member-weak": 1,
  "topic-shared-source": 0.8,
  "topic-shared-tag": 0.8,
  "unfiled-member": 0.6,
  "index-parent": 1.2,
  similar: 0.6,
};

const DASHED: ReadonlySet<GraphLinkType> = new Set<GraphLinkType>([
  "tag",
  "similar",
  "member-weak",
  "topic-shared-source",
  "topic-shared-tag",
  "unfiled-member",
  "index-parent",
]);

/** 库的 LinkObject 泛型与我们的 GraphLink 不完全重合，安全取 type。 */
function linkType(link: unknown): GraphLinkType | undefined {
  return (link as { type?: GraphLinkType } | null)?.type;
}

const WikiGraph2D = forwardRef<
  { zoomToFit: (ms?: number, px?: number) => void },
  WikiGraph2DProps
>(function WikiGraph2D(props, ref) {
  const weakDocs = Boolean(props.weakDocs);
  return (
    <ForceGraph2D
      ref={ref as never}
      width={props.width}
      height={props.height}
      graphData={props.graphData}
      cooldownTicks={props.reducedMotion ? 1 : undefined}
      backgroundColor="transparent"
      nodeRelSize={0}
      onNodeClick={(node) =>
        props.onNodeClick({ id: node.id != null ? String(node.id) : undefined })
      }
      onBackgroundClick={props.onBackgroundClick}
      onNodeHover={(node) =>
        props.onNodeHover(
          node ? { id: node.id != null ? String(node.id) : undefined } : null,
        )
      }
      linkColor={(link) => props.colors[linkType(link) ?? "tag"] ?? "#94A3B8"}
      linkWidth={(link) => LINK_WIDTH[linkType(link) ?? "tag"] ?? 1}
      linkLineDash={(link) => {
        const type = linkType(link);
        return type && DASHED.has(type) ? [2, 2] : null;
      }}
      nodeCanvasObject={(
        node: GraphNode & { x?: number; y?: number },
        ctx: CanvasRenderingContext2D,
        globalScale: number,
      ) => {
        const isNeighbor = !props.neighbors || props.neighbors.has(node.id);
        const color = props.colors[node.kind] ?? "#94A3B8";
        const dimDoc = weakDocs && node.kind === "doc";
        ctx.save();
        ctx.globalAlpha = isNeighbor ? (dimDoc ? 0.35 : 1) : 0.1;
        const radius = KIND_RADIUS[node.kind];
        ctx.beginPath();
        ctx.arc(node.x ?? 0, node.y ?? 0, radius, 0, Math.PI * 2);

        // 待编译 / 未归档是派生虚拟节点：虚线空心，明确不是真实文档。
        const virtual = node.kind === "pending" || node.kind === "unfiled";
        if (virtual) {
          ctx.setLineDash([3, 2]);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.fillStyle = color;
          ctx.fill();
          // 主题节点加一圈外环：主题层始终比文档醒目。
          if (node.kind === "topic") {
            ctx.lineWidth = 2;
            ctx.strokeStyle = color;
            ctx.stroke();
          }
        }

        // 标注策略：主题层常显；文档只在悬停/聚焦邻居或非主题视图的小库里显示。
        const docLike = node.kind === "doc" || node.kind === "draft";
        const showLabel =
          !docLike ||
          props.hovered === node.id ||
          (props.neighbors?.has(node.id) ?? false) ||
          (!weakDocs && props.showAllLabels);
        if (showLabel && globalScale > 0.5) {
          ctx.font = `${11 / globalScale}px sans-serif`;
          ctx.textAlign = "center";
          ctx.fillStyle = props.colors.text ?? "#94A3B8";
          const label =
            node.title.length > 14 ? `${node.title.slice(0, 13)}…` : node.title;
          ctx.fillText(label, node.x ?? 0, (node.y ?? 0) + radius + 12 / globalScale);
        }
        ctx.restore();
      }}
      /**
       * 隐藏命中画布（点选的关键）：force-graph 的点击/悬停不看可见圆，
       * 而是在一张影子 canvas 上按唯一拾取色画命中区再读像素。默认实现
       * 半径 = sqrt(nodeVal) * nodeRelSize + 1px——我们为了自绘节点把
       * nodeRelSize 设成了 0，于是命中区只剩约 1 像素，**平面模式点不中**。
       * 修法：按可见圆的实际半径重画命中区，再加一段与缩放无关的屏幕余量。
       */
      nodePointerAreaPaint={(node, color, ctx, globalScale) => {
        const n = node as GraphNode & { x?: number; y?: number };
        const scale = globalScale > 0 ? globalScale : 1;
        const radius = KIND_RADIUS[n.kind] + HIT_PADDING_PX / scale;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(n.x ?? 0, n.y ?? 0, radius, 0, Math.PI * 2);
        ctx.fill();
      }}
    />
  );
});

export default WikiGraph2D;
