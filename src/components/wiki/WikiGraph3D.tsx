"use client";

import { forwardRef, useEffect, useRef } from "react";
import ForceGraph3D from "react-force-graph-3d";
import type { ForceGraphMethods } from "react-force-graph-3d";
import * as Three from "three";

import type { GraphLink, GraphNode } from "@/lib/wiki/graph";

/**
 * 3D 星系模式（智库可感知方案 阶段二的"炫点"）。
 *
 * 整个组件（连同 three / WebGL 管线）只在切到星系模式时被 dynamic import——
 * 不用 3D 的用户不为它付任何下载成本。数据与 2D 完全同源（同一份三边派生），
 * 区别只在呈现：WebGL 点云 + 旋转拖拽，"我的知识像星系一样铺开"。
 */

export interface WikiGraph3DProps {
  width: number;
  height: number;
  graphData: {
    nodes: Array<GraphNode & { x?: number; y?: number; z?: number }>;
    links: Array<GraphLink & Record<string, unknown>>;
  };
  colors: Record<string, string>;
  onNodeClick: (node: { id?: string }) => void;
  /** 挂载后把 zoomToFit 能力交给父组件（与 2D 壳同一约定）。 */
  bindRef: (ref: { zoomToFit: (ms?: number, px?: number) => void } | null) => void;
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

const WikiGraph3D = forwardRef<never, WikiGraph3DProps>(function WikiGraph3D(props, _ref) {
  const fgRef = useRef<ForceGraphMethods | undefined>(undefined);

  useEffect(() => {
    props.bindRef(fgRef.current ? { zoomToFit: (ms, px) => fgRef.current?.zoomToFit(ms, px) } : null);
  }, [props]);

  return (
    <ForceGraph3D
      ref={fgRef}
      width={props.width}
      height={props.height}
      graphData={props.graphData}
      backgroundColor="rgba(0,0,0,0)"
      showNavInfo={false}
      nodeRelSize={0}
      nodeThreeObject={(node) => {
        const n = node as GraphNode & { x?: number; y?: number; z?: number };
        // 球体节点：按形态定大小与颜色（与 2D 同一套颜色映射）。
        const color = props.colors[n.kind] ?? "#94A3B8";
        const geometry = new Three.SphereGeometry(KIND_RADIUS[n.kind] / 2, 12, 12);
        const material = new Three.MeshLambertMaterial({
          color,
          transparent: true,
          opacity: 0.9,
        });
        return new Three.Mesh(geometry, material);
      }}
      linkColor={(link) => props.colors[linkType(link) ?? "tag"] ?? "#94A3B8"}
      linkWidth={(link) => {
        const type = linkType(link);
        return type === "cite" ? 1.5 : type === "tag" ? 0.5 : 0.2;
      }}
      linkOpacity={0.4}
      onNodeClick={(node) =>
        props.onNodeClick({ id: node.id != null ? String(node.id) : undefined })
      }
    />
  );
});

export default WikiGraph3D;
