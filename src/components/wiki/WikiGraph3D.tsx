"use client";

import { forwardRef, useEffect, useRef } from "react";
import ForceGraph3D from "react-force-graph-3d";
import type { ForceGraphMethods } from "react-force-graph-3d";
import * as Three from "three";

import type { GraphLink, GraphLinkType, GraphNode } from "@/lib/wiki/graph";
import { isVirtualKind } from "./graph-constants";

/**
 * 3D 星系模式（智库可感知方案 阶段二 + 主题视图与分层知识图谱方案 §5.4）。
 *
 * 整个组件（连同 three / WebGL 管线）只在切到星系模式时被 dynamic import——
 * 不用 3D 的用户不为它付任何下载成本。主题视图用球壳上的主题节点
 * （父组件钉住 fx/fy/fz）＋ 周围的小文档星团；文档层视图与旧行为一致。
 */

export interface WikiGraph3DProps {
  width: number;
  height: number;
  graphData: {
    nodes: Array<GraphNode & { x?: number; y?: number; z?: number }>;
    links: Array<GraphLink & Record<string, unknown>>;
  };
  colors: Record<string, string>;
  /** 主题视图：文档节点降低不透明度，先看结构再看细节。 */
  weakDocs?: boolean;
  onNodeClick: (node: { id?: string }) => void;
  /** 点空白关抽屉：与平面模式同口径。 */
  onBackgroundClick: () => void;
  /** 挂载后把 zoomToFit 能力交给父组件（与 2D 壳同一约定）。 */
  bindRef: (ref: { zoomToFit: (ms?: number, px?: number) => void } | null) => void;
}

const KIND_RADIUS: Record<GraphNode["kind"], number> = {
  topic: 8,
  synthesis: 6,
  index: 5,
  doc: 4,
  draft: 3,
  pending: 6,
  unfiled: 6,
};

const LINK_WIDTH: Record<GraphLinkType, number> = {
  "topic-link": 4,
  link: 4,
  cite: 3,
  "member-strong": 3,
  tag: 1.8,
  "member-weak": 1.8,
  "topic-shared-source": 1.2,
  "topic-shared-tag": 1.2,
  "unfiled-member": 1.2,
  "index-parent": 1.8,
  similar: 1.2,
};

/** 库的 LinkObject 泛型与我们的 GraphLink 不完全重合，安全取 type。 */
function linkType(link: unknown): GraphLinkType | undefined {
  return (link as { type?: GraphLinkType } | null)?.type;
}

const WikiGraph3D = forwardRef<never, WikiGraph3DProps>(function WikiGraph3D(props, _ref) {
  const fgRef = useRef<ForceGraphMethods | undefined>(undefined);

  useEffect(() => {
    props.bindRef(
      fgRef.current ? { zoomToFit: (ms, px) => fgRef.current?.zoomToFit(ms, px) } : null,
    );
    return () => props.bindRef(null);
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
        const color = new Three.Color(props.colors[n.kind] ?? "#94A3B8");
        const virtual = isVirtualKind(n.kind);
        const dimDoc = Boolean(props.weakDocs) && n.kind === "doc";
        const group = new Three.Group();
        // 虚拟节点用线框球，明确"这是派生分组，不是真实文档"。
        group.add(
          new Three.Mesh(
            new Three.SphereGeometry(KIND_RADIUS[n.kind], 24, 24),
            virtual
              ? new Three.MeshBasicMaterial({
                  color,
                  wireframe: true,
                  transparent: true,
                  opacity: 0.7,
                })
              : new Three.MeshBasicMaterial({
                  color,
                  transparent: dimDoc,
                  opacity: dimDoc ? 0.35 : 1,
                }),
          ),
        );
        if (!virtual) {
          const halo = new Three.Mesh(
            new Three.SphereGeometry(KIND_RADIUS[n.kind] * 1.6, 24, 24),
            new Three.MeshBasicMaterial({
              color,
              transparent: true,
              opacity: dimDoc ? 0.06 : 0.18,
              depthWrite: false,
            }),
          );
          group.add(halo);
        }
        return group;
      }}
      linkColor={(link) => props.colors[linkType(link) ?? "tag"] ?? "#94A3B8"}
      linkWidth={(link) => LINK_WIDTH[linkType(link) ?? "tag"] ?? 1}
      linkOpacity={0.6}
      onNodeClick={(node) =>
        props.onNodeClick({ id: node.id != null ? String(node.id) : undefined })
      }
      onBackgroundClick={props.onBackgroundClick}
    />
  );
});

export default WikiGraph3D;
