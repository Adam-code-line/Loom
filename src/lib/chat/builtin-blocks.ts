import { createElement } from "react";
import type { ZodTypeAny } from "zod";

import { registerBlock } from "@/lib/extensions/registry";
import type { BlockSpec } from "@/lib/extensions/types";
import {
  ArtifactBlockSchema,
  CanvasBlockSchema,
  ChartBlockSchema,
  ComponentBlockSchema,
  MarkdownBlockSchema,
} from "@/lib/chat/blocks-schema";
import type {
  ArtifactBlockT,
  CanvasBlockT,
  ChartBlockT,
  ComponentBlockT,
  MarkdownBlockT,
} from "@/lib/chat/blocks-schema";
import { MarkdownBlock } from "@/components/render/MarkdownBlock";
import { ChartBlock } from "@/components/render/ChartBlock";
import { CanvasBlock } from "@/components/render/CanvasBlock";
import { ComponentBlock } from "@/components/render/ComponentBlock";
import { ArtifactBlock } from "@/components/render/ArtifactBlock";

/**
 * 注册 5 类内置 Block。
 *
 * 这 5 个 BlockSpec 是块协议与渲染层之间的"胶水"：
 *   - kind 与 BlockSchema.discriminated union 一一对应
 *   - schema 用于解析阶段校验
 *   - render 把 spec 转发给具体渲染器（components/render/*）
 *
 * 用户扩展块的"参考实现"也是这个结构：自己写一个 schema + render，然后调 registerBlock。
 *
 * 备注：render 用 `createElement` 直接调用，而不是 JSX。原因——
 *   在 `return <Type props=... />` 形式下，SWC parser 会把以大写字母开头的标签名
 *   误判为 TypeScript 泛型（<Type<...>>），从而报 "Expected '>', got 'props'"。
 *   用 createElement 完全绕开 JSX 解析，避免歧义。
 */

export function registerBuiltinBlocks(): void {
  // 1. markdown：默认块，未被任何 fence 包裹的文本都归这里。
  const markdownSpec: BlockSpec<MarkdownBlockT> = {
    kind: "markdown",
    label: "Markdown",
    description: "默认块：未用 ```fence``` 包裹的文本都渲染为 Markdown。",
    category: "content",
    schema: MarkdownBlockSchema as unknown as ZodTypeAny,
    render: ({ payload }) => {
      const p = payload as MarkdownBlockT;
      return createElement(MarkdownBlock, { source: p.source });
    },
  };
  registerBlock(markdownSpec);

  // 2. chart：自写 SVG 4 类图表。
  const chartSpec: BlockSpec<ChartBlockT> = {
    kind: "chart",
    label: "图表",
    description: "SVG 图表：折 / 柱 / 饼 / 雷达。",
    category: "data",
    schema: ChartBlockSchema as unknown as ZodTypeAny,
    render: ({ payload }) => {
      const p = payload as ChartBlockT;
      return createElement(ChartBlock, { block: p });
    },
  };
  registerBlock(chartSpec);

  // 3. canvas：自绘 SVG 指令（rect / circle / line / text / arrow）。
  const canvasSpec: BlockSpec<CanvasBlockT> = {
    kind: "canvas",
    label: "画布",
    description: "自绘指令：rect / circle / line / text / arrow。",
    category: "media",
    schema: CanvasBlockSchema as unknown as ZodTypeAny,
    render: ({ payload }) => {
      const p = payload as CanvasBlockT;
      return createElement(CanvasBlock, { block: p });
    },
  };
  registerBlock(canvasSpec);

  // 4. component：白名单 React 组件，按 blockKind 二次查 Registry。
  const componentSpec: BlockSpec<ComponentBlockT> = {
    kind: "component",
    label: "组件",
    description: "白名单 React 组件；blockKind 引用另一个 BlockSpec。",
    category: "content",
    schema: ComponentBlockSchema as unknown as ZodTypeAny,
    render: ({ payload }) => {
      const p = payload as ComponentBlockT;
      return createElement(ComponentBlock, { block: p });
    },
  };
  registerBlock(componentSpec);

  // 5. artifact：与 component 同源，语义代表"完整落地页片段"。
  const artifactSpec: BlockSpec<ArtifactBlockT> = {
    kind: "artifact",
    label: "工件",
    description: "落地页片段：hero / pricing / features 等可单独精修。",
    category: "layout",
    schema: ArtifactBlockSchema as unknown as ZodTypeAny,
    render: ({ payload }) => {
      const p = payload as ArtifactBlockT;
      return createElement(ArtifactBlock, { block: p });
    },
  };
  registerBlock(artifactSpec);
}