import { serializeBlockFence } from "@/lib/chat/block-fence";
import type { ArtifactBlockNode } from "./types";

/**
 * 工件 → markdown 序列化桥（工件退役三步 §7.2，期⑤）。
 *
 * 把工件里拍平的 blocks JSON 还原成"对话里的原文"形态：块回到围栏
 * （```kind + 规范 JSON），markdown 节点直接回原文。产出的字符串可以
 * 直接作为 Document.content 落库——解析器读它得到的块，与工作台里
 * 渲染的是同一份协议，不丢不变形。
 *
 * 这是"存量工件一键转文档"的核心：工件实体退役后，内容以文档（有
 * 原文、可搜索、可导出）的形态继续存活。
 *
 * 未注册 kind 的块也原样序列化：解析/渲染侧会退化成源码文本——与
 * blocks-parser 的降级策略一致（诚实展示，不悄悄吞内容）。
 */
export function serializeArtifactToMarkdown(nodes: readonly ArtifactBlockNode[]): string {
  const parts: string[] = [];
  for (const node of nodes) {
    // markdown 节点的正文存在 props.source（MarkdownBlockT 的协议字段）。
    const source = typeof (node.props as { source?: unknown }).source === "string"
      ? ((node.props as { source: string }).source as string).trim()
      : "";
    if (node.kind === "markdown" && source) {
      parts.push(source);
      continue;
    }
    parts.push(serializeBlockFence(node.kind, node.props).trim());
  }
  return parts.filter(Boolean).join("\n\n");
}
