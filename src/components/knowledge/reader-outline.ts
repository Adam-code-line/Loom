"use client";

import { useSyncExternalStore } from "react";

import type { OutlineItem } from "@/lib/documents/outline";

/**
 * 阅读左栏的大纲通道（DocEditor → ReaderSidebar）。
 *
 * 为什么不用 React Context：阅读页是「服务端页面 → 客户端 ReaderFrame →
 * 服务端渲染的 children（含 DocEditor）」的结构，大纲需要从 children 里的
 * DocEditor 反向发布给外壳。用模块级 store + `useSyncExternalStore`，
 * 不依赖组件树边界，也不引入额外状态库。
 *
 * `docId` 一并记录：切换文档时，新 DocEditor 发布前左栏先判为旧数据并显示空，
 * 不需要依赖 effect 的执行顺序做 reset。
 */
interface OutlineSnapshot {
  docId: string;
  items: OutlineItem[];
  signature: string;
}

let snapshot: OutlineSnapshot = { docId: "", items: [], signature: "" };
let focusTick = 0;
const outlineListeners = new Set<() => void>();
const focusListeners = new Set<() => void>();

export function publishReaderOutline(
  docId: string,
  items: OutlineItem[],
  signature: string,
) {
  if (snapshot.docId === docId && snapshot.signature === signature) return;
  snapshot = { docId, items, signature };
  outlineListeners.forEach((listener) => listener());
}

function subscribeOutline(listener: () => void) {
  outlineListeners.add(listener);
  return () => outlineListeners.delete(listener);
}

/** 当前文档的大纲；docId 不匹配时由调用方当作空。 */
export function useReaderOutline() {
  return useSyncExternalStore(subscribeOutline, () => snapshot, () => snapshot);
}

/** 工具条「大纲」：不依赖 Context，窄屏也能唤出阅读导航。 */
export function requestReaderOutlineFocus() {
  focusTick += 1;
  focusListeners.forEach((listener) => listener());
}

function subscribeFocus(listener: () => void) {
  focusListeners.add(listener);
  return () => focusListeners.delete(listener);
}

export function useReaderOutlineFocusRequest() {
  return useSyncExternalStore(subscribeFocus, () => focusTick, () => focusTick);
}
