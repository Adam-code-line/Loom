import type { Block } from "@/lib/chat/blocks-schema";
import { MarkdownBlock } from "./MarkdownBlock";
import { ChartBlock } from "./ChartBlock";
import { CanvasBlock } from "./CanvasBlock";
import { ComponentBlock } from "./ComponentBlock";
import { ArtifactBlock } from "./ArtifactBlock";

/**
 * BlockScheduler：按 block.kind 路由到对应渲染器。
 *
 *   - 路由表与 lib/chat/blocks-schema.ts 的 discriminated union 一一对应。
 *   - 五个内置 BlockSpec 也通过这里分发——也就是说，"哪个 BlockSpec 处理哪种 kind"
 *     与"哪个组件渲染哪种 kind"是同构的，新增块只需在两处对齐。
 *
 * 为什么不让 BlockSpec.render 直接渲染？
 *   - 渲染器组件（components/render/*）也需要被 BlockScheduler 之外的地方复用：
 *     比如未来 "工件精修工作台" 可能单独引用 ChartBlock 来渲染检视器内的实时预览。
 *   - 分发壳 + 渲染器两层让单元测试和 Storybook 更友好。
 */
export function BlockScheduler({ block }: { block: Block }) {
  switch (block.kind) {
    case "markdown":
      return <MarkdownBlock source={block.source} />;
    case "chart":
      return <ChartBlock block={block} />;
    case "canvas":
      return <CanvasBlock block={block} />;
    case "component":
      return <ComponentBlock block={block} />;
    case "artifact":
      return <ArtifactBlock block={block} />;
    default:
      return null;
  }
}