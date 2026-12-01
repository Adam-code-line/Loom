/**
 * 图谱组件间共享的纯常量。
 *
 * 单独放这里而不是 WikiGraph2D.tsx：编排组件（WikiGraph.tsx）要用
 * LABEL_ALL_MAX，但 WikiGraph2D 顶部静态 import 了 react-force-graph-2d
 * （SSR 一求值就 window is not defined）。常量走独立文件，编排组件
 * 永远不直接 import 画布壳——dynamic(ssr:false) 的隔离才不会被静态
 * 引用链架空。
 */

/** 小库全量标注阈值：节点 ≤ 此数时每颗都写名字（大库只标编译知识 + 悬停）。 */
export const LABEL_ALL_MAX = 20;
