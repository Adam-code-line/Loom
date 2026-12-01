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
 *
 * 排障记录（2026-12-01"两个球"反馈）：小库（几篇文档）在 3D 里是几颗
 * 远距小球——没有标签、球体太小、颜色靠灯光。修正：球体按形态半径并
 * *自发光*（MeshBasicMaterial + 描边，不依赖场景灯光），悬停出标题
 * tooltip，连线加粗到可见。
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
  /** 点空白关抽屉：与平面模式同口径（此前只有「关闭」按钮能关）。 */
  onBackgroundClick: () => void;
  /** 挂载后把 zoomToFit 能力交给父组件（与 2D 壳同一约定）。 */
  bindRef: (ref: { zoomToFit: (ms?: number, px?: number) => void } | null) => void;
}

/** 3D 球体半径（世界单位）：比 2D 大一档，小库也要"看得见、点得中"。 */
const KIND_RADIUS: Record<GraphNode["kind"], number> = {
  synthesis: 6,
  index: 5,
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
      // 悬停 tooltip 直接给标题（3D 没有画布文字，默认只显示 id 没有可读性）。
      nodeLabel={(node: unknown) => (node as GraphNode).title}
      nodeThreeObject={(node) => {
        const n = node as GraphNode;
        // 自发光球体（MeshBasicMaterial）：不依赖场景灯光，明暗主题下颜色
        // 都忠实于 --chart-* 变量；外面再包一圈半透明光晕，星系感。
        const color = new Three.Color(props.colors[n.kind] ?? "#94A3B8");
        const group = new Three.Group();
        group.add(
          new Three.Mesh(
            new Three.SphereGeometry(KIND_RADIUS[n.kind], 24, 24),
            new Three.MeshBasicMaterial({ color }),
          ),
        );
        const halo = new Three.Mesh(
          new Three.SphereGeometry(KIND_RADIUS[n.kind] * 1.6, 24, 24),
          new Three.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: 0.18,
            depthWrite: false,
          }),
        );
        group.add(halo);
        return group;
      }}
      linkColor={(link) => props.colors[linkType(link) ?? "tag"] ?? "#94A3B8"}
      linkWidth={(link) => {
        const type = linkType(link);
        // 双链（P3）第一类边：最粗。
        return type === "link" ? 4 : type === "cite" ? 3 : type === "tag" ? 1.5 : 0.8;
      }}
      linkOpacity={0.6}
      onNodeClick={(node) =>
        props.onNodeClick({ id: node.id != null ? String(node.id) : undefined })
      }
      onBackgroundClick={props.onBackgroundClick}
    />
  );
});

export default WikiGraph3D;
