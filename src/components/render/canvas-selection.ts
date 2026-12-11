"use client";

import { useSyncExternalStore } from "react";

/**
 * canvas 图元选中总线（docs/01-渲染与块管线/块编辑方案.md §3，P2）。
 *
 * 编辑面板（锚定浮层里）和画布（流内）是兄弟组件，选中状态要**双向同步**：
 * 列表点行 → 画布高亮；画布点图元 → 列表展开该行。把状态提升到 ChatBlock
 * 意味着通用组件要懂 canvas 细节，所以走模块级小 store——UI-only、不落盘、
 * 按 blockId 隔离；component 委托渲染的画布没有实例 id，消费方各自降级。
 *
 * 为什么手写而不是 zustand：状态就一个双键 Map，`useSyncExternalStore`
 * 的 20 行等价物足够，不值得为一个 ephemeral 选中态加依赖。API 形状与
 * zustand 对齐——将来偏好层（`docs/01-渲染与块管线/块个性化定制方案.md`）若需要真状态库
 * （persist / devtools / 跨面板共享），把这里换成 `create()` 即可，
 * 消费方几乎不动。
 */

interface SelectionSnapshot {
  /** blockId → 选中的 op 下标；undefined = 未选中。 */
  selected: Record<string, number | undefined>;
  /** blockId → 悬停的 op 下标（列表 hover ↔ 画布 hover 同步）。 */
  hover: Record<string, number | undefined>;
}

let snapshot: SelectionSnapshot = { selected: {}, hover: {} };
const listeners = new Set<() => void>();

function setKey(
  key: "selected" | "hover",
  blockId: string,
  opIndex: number | undefined,
) {
  if (snapshot[key][blockId] === opIndex) return;
  snapshot = { ...snapshot, [key]: { ...snapshot[key], [blockId]: opIndex } };
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return snapshot;
}

/** 选中某块的某个图元；再传 undefined 取消选中。 */
export function selectOp(blockId: string, opIndex: number | undefined) {
  setKey("selected", blockId, opIndex);
}

/** 悬停同步（不抢 selected）。 */
export function hoverOp(blockId: string, opIndex: number | undefined) {
  setKey("hover", blockId, opIndex);
}

/** 编辑面板关闭时清干净，避免高亮滞留在画布上。 */
export function clearSelection(blockId: string) {
  setKey("selected", blockId, undefined);
  setKey("hover", blockId, undefined);
}

/** 测试与调试用：不经 hook 直接读当前值。 */
export function peekSelection(blockId: string) {
  return snapshot.selected[blockId];
}

/** 订阅某块的选中态。actions 是模块级稳定引用，不会引起重渲染。 */
export function useCanvasSelection(blockId: string) {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    selected: snap.selected[blockId],
    hover: snap.hover[blockId],
    selectOp,
    hoverOp,
  };
}
