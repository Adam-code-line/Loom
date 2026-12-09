"use client";

import { createContext, useContext } from "react";

import type { OutlineItem } from "@/lib/documents/outline";
import type { ReaderNav } from "@/lib/documents/reader-nav";

export type ReaderTab = "outline" | "space" | "relations";

export interface ReaderContextValue {
  docId: string;
  nav: ReaderNav;
  outline: OutlineItem[];
  outlineSignature: string;
  /** DocEditor 把正文派生的大纲发布给左栏（签名不变时不触发重渲染）。 */
  publishOutline: (items: OutlineItem[], signature: string) => void;
  tab: ReaderTab;
  setTab: (tab: ReaderTab) => void;
  /** 工具条「大纲」入口：切到目录；窄屏同时打开导航抽屉。 */
  focusOutline: () => void;
}

export const ReaderContext = createContext<ReaderContextValue | null>(null);

/** 阅读左栏状态；不在阅读镜头里时返回 null。 */
export function useReaderContext() {
  return useContext(ReaderContext);
}
