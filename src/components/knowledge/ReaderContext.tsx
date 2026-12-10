"use client";

import { createContext, useContext } from "react";

import type { ReaderTree } from "@/lib/documents/reader-tree";
import type { ReaderNav } from "@/lib/documents/reader-nav";

export type ReaderTab = "outline" | "space" | "relations";

export interface ReaderContextValue {
  docId: string;
  nav: ReaderNav;
  /** 知识树；共享文档 / 取数失败时为空，左栏回退到同目录列表。 */
  tree?: ReaderTree;
  tab: ReaderTab;
  setTab: (tab: ReaderTab) => void;
}

export const ReaderContext = createContext<ReaderContextValue | null>(null);

/** 阅读左栏状态；不在阅读镜头里时返回 null。 */
export function useReaderContext() {
  return useContext(ReaderContext);
}
