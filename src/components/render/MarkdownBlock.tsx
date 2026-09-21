import { Markdown } from "@/lib/chat/markdown";

/**
 * Markdown 块渲染器：直接把字符串交给 Markdown 组件。
 *
 * Markdown 组件内部已经做了 react-markdown + remark-gfm 的接入 +
 * 主题克制样式（黑字为主，仅链接 hover 走主题色）。
 */
export function MarkdownBlock({ source }: { source: string }) {
  return <Markdown source={source} />;
}