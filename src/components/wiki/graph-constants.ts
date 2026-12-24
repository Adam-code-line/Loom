/**
 * 图谱组件间共享的纯常量。
 *
 * 单独放这里而不是 WikiGraph2D.tsx：编排组件（WikiGraph.tsx）要用
 * LABEL_ALL_MAX，但 WikiGraph2D 顶部静态 import 了 react-force-graph-2d
 * （SSR 一求值就 window is not defined）。常量走独立文件，编排组件
 * 永远不直接 import 画布壳——dynamic(ssr:false) 的隔离才不会被静态
 * 引用链架空。
 *
 * 线宽 / 虚线集合 / 虚拟节点判定也放这里：图例必须和画布同一份口径，
 * 否则"图例写虚线、画布画实线"这类漂移会反复出现。
 */

import type { GraphLinkType, GraphNode } from "@/lib/wiki/graph";

/** 小库全量标注阈值：节点 ≤ 此数时每颗都写名字（大库只标编译知识 + 悬停）。 */
export const LABEL_ALL_MAX = 20;

/** 平面画布线宽（图例样本同步读取）。细线下限 1px：再细在亮色底上等于没画。 */
export const LINK_WIDTH: Record<GraphLinkType, number> = {
  "topic-link": 3,
  link: 2.5,
  cite: 2,
  "member-strong": 2,
  tag: 1.4,
  "member-weak": 1.4,
  "topic-shared-source": 1,
  "topic-shared-tag": 1,
  "unfiled-member": 1,
  "index-parent": 1.4,
  similar: 1,
};

/** 平面画布用虚线绘制的边类型（图例样本同步读取）。 */
export const DASHED_LINKS: ReadonlySet<GraphLinkType> = new Set<GraphLinkType>([
  "tag",
  "similar",
  "member-weak",
  "topic-shared-source",
  "topic-shared-tag",
  "unfiled-member",
  "index-parent",
]);

/**
 * 派生虚拟节点（待生成主题 / 未归档）画成虚线圈：它们代表分组，
 * 不是真实文档。图例与画布共用这一判定。
 */
export function isVirtualKind(kind: GraphNode["kind"]): boolean {
  return kind === "pending" || kind === "unfiled";
}

/**
 * 主题变量 → 可画色。
 *
 * 变量值写成**空格分隔**的 HSL 分量（`30 12% 47%`，CSS Color 4 写法），
 * 浏览器和 canvas 都认；但 **three 的 `Color` 只认逗号分隔**
 * （`hsl(30, 12%, 47%)`），空格写法会被判成非法并静默回退成**纯白**——
 * 星系模式（3D）节点曾经因此在明暗两种模式下都是白点（2026-12-24 排查）。
 * 所以颜色一律经这里归一成逗号写法，2D / 3D / 图例共用同一份字符串。
 */
export function cssColor(value: string): string {
  const v = value.trim();
  if (!v) return "#94A3B8";
  const parts = v.split(/\s+/);
  if (
    parts.length === 3 &&
    parts[1]!.endsWith("%") &&
    parts[2]!.endsWith("%")
  ) {
    return `hsl(${parts[0]}, ${parts[1]}, ${parts[2]})`;
  }
  return v.includes("%") ? `hsl(${v})` : v;
}
