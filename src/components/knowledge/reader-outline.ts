"use client";

import { create } from "zustand";

import type { OutlineItem } from "@/lib/documents/outline";

/**
 * 阅读左栏的大纲通道（DocEditor → ReaderSidebar）。
 *
 * 为什么用 store 而不是 Context：阅读页是「服务端页面 → 客户端 ReaderFrame
 * → 服务端渲染的 children（含 DocEditor）」的结构，大纲需要从 children 里的
 * DocEditor 反向发布给外壳。Context 跨这层边界不可靠，store 是模块级单例，
 * 不依赖组件树。
 *
 * 为什么用 zustand：项目已有 zustand（偏好 / 鲁姆两个 store），这里保持同一套
 * 订阅范式；zustand v5 内部同样走 `useSyncExternalStore`，行为与手写 store 等价，
 * 但 selector 级订阅更明确。
 *
 * `docId` 一并记录：切换文档时，新 DocEditor 发布前左栏先判为旧数据并显示空，
 * 不需要依赖 effect 执行顺序做 reset。签名不变时 `publish` 直接忽略，避免
 * 正文普通击键重渲染左栏。
 */
interface ReaderOutlineState {
  docId: string;
  items: OutlineItem[];
  signature: string;
  /** 工具条「大纲」的点击计数：只用来通知外壳切 tab / 打开抽屉。 */
  focusTick: number;
  publish: (docId: string, items: OutlineItem[], signature: string) => void;
  requestFocus: () => void;
}

const useReaderOutlineStore = create<ReaderOutlineState>()((set, get) => ({
  docId: "",
  items: [],
  signature: "",
  focusTick: 0,
  publish: (docId, items, signature) => {
    const current = get();
    if (current.docId === docId && current.signature === signature) return;
    set({ docId, items, signature });
  },
  requestFocus: () => set((state) => ({ focusTick: state.focusTick + 1 })),
}));

export function publishReaderOutline(
  docId: string,
  items: OutlineItem[],
  signature: string,
) {
  useReaderOutlineStore.getState().publish(docId, items, signature);
}

/** 工具条「大纲」：不依赖 Context，窄屏也能唤出阅读导航。 */
export function requestReaderOutlineFocus() {
  useReaderOutlineStore.getState().requestFocus();
}

/**
 * 当前文档的大纲。三个字段分别订阅：selector 返回新对象会破坏 zustand 的
 * `Object.is` 比较，导致每次渲染都被认为是新值。
 */
export function useReaderOutline() {
  const docId = useReaderOutlineStore((state) => state.docId);
  const items = useReaderOutlineStore((state) => state.items);
  const signature = useReaderOutlineStore((state) => state.signature);
  return { docId, items, signature };
}

export function useReaderOutlineFocusRequest() {
  return useReaderOutlineStore((state) => state.focusTick);
}
