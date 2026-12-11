import { serializeBlockFence } from "@/lib/chat/block-fence";

/**
 * 工件节点 → markdown 序列化桥（只服务退役迁移）。
 *
 * 工件线已退役（docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md §2），`Artifact` 表里的
 * 存量由 `scripts/retire-artifacts.ts` 一键转成文档：
 * 块回到围栏（```kind + 规范 JSON），markdown 节点直接回原文。产出的
 * 字符串直接作为 `Document.content` 落库——解析器读它得到的块，与旧
 * 工作台里渲染的是同一份协议，不丢不变形。
 *
 * 保留在 src 而不是脚本里，是为了让 `verify/retire-artifacts.test.ts`
 * 能直接断言还原质量；工件其它模块（store / themes / types）已删除。
 *
 * 未注册 kind 的块也原样序列化：解析/渲染侧会退化成源码文本——与
 * blocks-parser 的降级策略一致（诚实展示，不悄悄吞内容）。
 */

/** 与旧 `lib/artifacts/types.ts` 的 ArtifactBlockNode 同形（类型随模块删除收进这里）。 */
export interface RetiredArtifactNode {
  id: string;
  kind: string;
  props: Record<string, unknown>;
}

export function serializeArtifactToMarkdown(
  nodes: readonly RetiredArtifactNode[],
): string {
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
