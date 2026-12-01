"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";

/**
 * 双链渲染上下文（P3）：标题 → 文档 id 的映射，由文档阅读页（RSC）查好
 * 传进来，`Markdown` 渲染器消费它把 `[[标题]]` 预处理成内部链接。
 *
 * 为什么走 context 而不是 prop：映射要穿透 DocEditor → DocBlock →
 * BlockScheduler → MarkdownBlock → Markdown 五层，而这些渲染组件是对话区
 * 共用的——prop 钻透会把 wiki 概念灌进聊天组件；context 则是对话区不挂
 * Provider 就完全无感（chat 里 [[ ]] 保持原样渲染，零影响）。
 *
 * 解析按 **owner 的库**（阅读页传 row.ownerId 的映射）：共享读者看到的
 * 双链解析结果和作者一致——链接语义属于文档，不属于观看者。
 */

/** 标题 → 文档 id（重名文档后写者胜，无唯一约束下的可接受取舍）。 */
export type WikiLinkMap = Record<string, string>;

const WikiLinkContext = createContext<WikiLinkMap | null>(null);

export function WikiLinkProvider({
  map,
  children,
}: {
  map: WikiLinkMap;
  children: ReactNode;
}) {
  const value = useMemo(() => map, [map]);
  return <WikiLinkContext.Provider value={value}>{children}</WikiLinkContext.Provider>;
}

/** 无 Provider 时返回 null：Markdown 据此跳过预处理（对话区路径）。 */
export function useWikiLinkMap(): WikiLinkMap | null {
  return useContext(WikiLinkContext);
}
