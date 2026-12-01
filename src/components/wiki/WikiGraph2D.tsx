"use client";

import { forwardRef } from "react";
import ForceGraph2D from "react-force-graph-2d";

import type { GraphLink, GraphNode } from "@/lib/wiki/graph";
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
  /** 悬停节点的邻居集合；null 表示没有悬停（全部正常透明度）。 */
  neighbors: Set<string> | null;
  /** 小库全量标注：节点 ≤ LABEL_ALL_MAX 时每颗都写名字（两篇文档不该是两颗无名小球）。 */
  showAllLabels: boolean;
  hovered: string | null;
  reducedMotion: boolean;
  onNodeClick: (node: { id?: string }) => void;
  onBackgroundClick: () => void;
  onNodeHover: (node: { id?: string } | null) => void;
}

const KIND_RADIUS: Record<GraphNode["kind"], number> = {
  synthesis: 7,
  index: 5.5,
  doc: 4,
  draft: 3,
};

/** 库的 LinkObject 泛型与我们的 GraphLink 不完全重合，安全取 type。 */
function linkType(link: unknown): GraphLink["type"] | undefined {
  return (link as { type?: GraphLink["type"] } | null)?.type;
}

const WikiGraph2D = forwardRef<
  { zoomToFit: (ms?: number, px?: number) => void },
  WikiGraph2DProps
>(function WikiGraph2D(props, ref) {
  return (
    <ForceGraph2D
      ref={ref as never}
      width={props.width}
      height={props.height}
      graphData={props.graphData}
      cooldownTicks={props.reducedMotion ? 1 : undefined}
      backgroundColor="transparent"
      nodeRelSize={0}
      onNodeClick={props.onNodeClick}
      onBackgroundClick={props.onBackgroundClick}
      onNodeHover={props.onNodeHover}
      linkColor={(link) => props.colors[linkType(link) ?? "tag"] ?? "#94A3B8"}
      linkWidth={(link) => {
        const type = linkType(link);
        // 双链是用户亲手写的第一类边：最粗。
        return type === "link" ? 2.5 : type === "cite" ? 2 : type === "tag" ? 1 : 0.6;
      }}
      linkLineDash={(link) => {
        const type = linkType(link);
        return type === "tag" ? [2, 2] : type === "similar" ? [1, 4] : null;
      }}
      nodeCanvasObject={(
        node: GraphNode & { x?: number; y?: number },
        ctx: CanvasRenderingContext2D,
        globalScale: number,
      ) => {
        const isNeighbor = !props.neighbors || props.neighbors.has(node.id);
        const color = props.colors[node.kind] ?? "#94A3B8";
        ctx.save();
        ctx.globalAlpha = isNeighbor ? 1 : 0.1;
        const radius = KIND_RADIUS[node.kind];
        ctx.beginPath();
        ctx.arc(node.x ?? 0, node.y ?? 0, radius, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        // 标注策略：小库全量（≤LABEL_ALL_MAX），大库只标编译知识 + 悬停节点。
        // 字号按缩放反算，保证屏幕上恒定大小。
        const showLabel =
          props.showAllLabels ||
          node.kind === "synthesis" ||
          node.kind === "index" ||
          props.hovered === node.id;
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
    />
  );
});

export default WikiGraph2D;
