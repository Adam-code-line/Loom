import { memo } from "react";

import type { ParsedBlock } from "@/lib/chat/blocks-parser";
import { MarkdownBlock } from "./MarkdownBlock";
import { BlockPending } from "./BlockPending";
import { ChartBlock } from "./ChartBlock";
import { CanvasBlock } from "./CanvasBlock";
import { TableBlock } from "./TableBlock";
import { FormBlock } from "./FormBlock";
import { ComponentBlock } from "./ComponentBlock";
import { ArtifactBlock } from "./ArtifactBlock";
import { Scene3dBlock } from "./Scene3dBlock";
import { SourceBlock } from "./SourceBlock";
import { DegradedBlock } from "./DegradedBlock";
import { WhiteboardBlock } from "./WhiteboardBlock";

/**
 * BlockScheduler：按 block.kind 路由到对应渲染器。
 *
 *   - 路由表与 lib/chat/blocks-schema.ts 的 discriminated union 一一对应。
 *   - 五个内置 BlockSpec 也通过这里分发——也就是说，"哪个 BlockSpec 处理哪种 kind"
 *     与"哪个组件渲染哪种 kind"是同构的，新增块只需在两处对齐。
 *   - 多出来的 `pending` 不是一种块，而是"围栏还没写完"的状态，
 *     由 BlockPending 显示骨架屏（见 BlockPending 的注释）。
 *
 * 为什么不让 BlockSpec.render 直接渲染？
 *   - 渲染器组件（components/render/*）也需要被 BlockScheduler 之外的地方复用：
 *     比如未来 "工件精修工作台" 可能单独引用 ChartBlock 来渲染检视器内的实时预览。
 *   - 分发壳 + 渲染器两层让单元测试和 Storybook 更友好。
 *
 * 为什么这些渲染器不用 next/dynamic 按需加载？
 *   - 四个加起来才 22KB 源码，且零重型依赖（图表是手写 SVG，没有 recharts/d3），
 *     打进首包几乎不增加体积。
 *   - 按需加载的代价是一次额外的 chunk 请求：请求要等"React 真的渲染到它"才发出，
 *     弱网下 200~500ms，这段时间只能显示骨架屏。省下的字节远不够抵这次往返。
 *   - 真要拆，也只适合将来接入的重型渲染器（Sandpack / Monaco / mermaid 量级），
 *     且应当配合空闲预热，而不是裸用 dynamic。
 *
 * 为什么包一层 memo：流式期间每来一个 delta，整条消息都会被重新解析一遍，
 * 解析产物是"最后一个块在变、前面的块没变"。配合 blocks-parser 的跨帧缓存，
 * 定型块拿到的是**同一个对象引用**，memo 于是直接跳过它们的渲染——
 * 只有正在增长的那个块会真正重渲染。
 * 前提是 key 稳定（block.id 由起始偏移生成），否则 memo 还没来得及命中就被重挂了。
 */
export const BlockScheduler = memo(function BlockScheduler({
  block,
}: {
  block: ParsedBlock;
}) {
  switch (block.kind) {
    case "markdown":
      return <MarkdownBlock source={block.source} />;
    case "pending":
      return <BlockPending kind={block.fenceKind} received={block.received} />;
    case "chart":
      return <ChartBlock block={block} />;
    case "canvas":
      return <CanvasBlock block={block} />;
    case "table":
      return <TableBlock block={block} />;
    case "form":
      return <FormBlock block={block} />;
    case "component":
      return <ComponentBlock block={block} />;
    case "artifact":
      return <ArtifactBlock block={block} />;
    case "scene3d":
      // 上面那排渲染器打进首包（四件套才 22KB，见本文件头注释）；
      // scene3d 是第一个例外——three 是重型依赖，Scene3dBlock 内部走
      // next/dynamic 边界，three 只进按需 chunk。
      return <Scene3dBlock block={block} />;
    case "source":
      return <SourceBlock block={block} />;
    case "whiteboard":
      // Excalidraw 是重依赖：WhiteboardBlock 内部走 next/dynamic 边界，
      // 与 scene3d 同款待遇（见本文件头注释）。
      return <WhiteboardBlock block={block} />;
    case "degraded":
      // 解析器的产物（不是模型产出的 kind）：把"为什么没渲染"亮给用户
      return <DegradedBlock block={block} />;
    default:
      return null;
  }
});
