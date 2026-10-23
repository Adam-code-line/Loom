import { nid } from "@/lib/utils";
import { getBlock } from "@/lib/extensions/registry";
import type { ArtifactBlockT } from "@/lib/chat/blocks-schema";
import type { ParsedBlock } from "@/lib/chat/blocks-parser";

import { normalizeBlocks } from "./normalize";
import type { Artifact, ArtifactBlockNode } from "./types";

/**
 * 「提升为工件」——把对话里的块变成工作台里可精修的工件。
 *
 * 有两类入口：
 *   1. `draftFromArtifactBlock`：```artifact``` 围栏（整页提案），容错逻辑见下方注释。
 *   2. `draftFromBlock` / `draftFromBlocks`：任意块（文本 / 图表 / 画布 / 组件）
 *      单独或成组地转成工件——这是"从对话里捞可复用积木"的主力路径。
 *
 * 三者都只产出**草稿**（Partial<Artifact>），不落库；落库由调用方
 * （createAndSave）负责，失败时也不会留下半成品工件。
 */

export interface PromoteOptions {
  name?: string;
  description?: string;
  themeId?: string;
}

/** 从 blocks 里挑一个最像"标题"的字段当工件名，挑不到就给个中性名。 */
function inferName(blocks: ArtifactBlockNode[]): string {
  const KEYS = ["title", "brand", "eyebrow", "name"];
  for (const node of blocks) {
    const props = node.props as Record<string, unknown>;
    for (const key of KEYS) {
      const value = props[key];
      if (typeof value === "string" && value.trim()) {
        return value.trim().slice(0, 40);
      }
    }
    // 文本段落没有 title，用正文第一行——比"对话工件"这种中性名有用得多。
    const source = props.source;
    if (typeof source === "string" && source.trim()) {
      return firstLine(source).slice(0, 40);
    }
  }
  return "对话工件";
}

/** 取正文第一行，并去掉 Markdown 的 # / * 等记号。 */
function firstLine(source: string): string {
  const line = source
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) return "";
  return line.replace(/^#{1,6}\s*/, "").replace(/[*_`>]/g, "").trim();
}

/** 单区块回退时，把协议层字段从 props 里剔掉，避免污染 schema。 */
function stripProtocolKeys(payload: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (key === "kind" || key === "id" || key === "blockKind" || key === "blocks") {
      continue;
    }
    out[key] = value;
  }
  return out;
}

export function draftFromArtifactBlock(
  block: ArtifactBlockT,
  options: PromoteOptions = {},
): Partial<Artifact> | null {
  const payload = (block.payload ?? {}) as Record<string, unknown>;

  const blocks = normalizeBlocks(payload.blocks);
  if (blocks.length > 0) {
    return {
      name: options.name ?? inferName(blocks),
      description:
        options.description ??
        (typeof payload.description === "string" ? payload.description : ""),
      themeId: options.themeId,
      blocks,
    };
  }

  const spec = getBlock(block.blockKind);
  if (!spec) return null;

  const props = stripProtocolKeys(payload);
  // payload 完全是空的时候，用 spec.example 兜底，至少让用户看到东西。
  const filled =
    Object.keys(props).length > 0 || !spec.example
      ? props
      : (spec.example as Record<string, unknown>);

  return {
    name: options.name ?? spec.label,
    description: options.description ?? spec.description,
    themeId: options.themeId,
    blocks: [{ id: nid("blk"), kind: block.blockKind, props: filled }],
  };
}

/**
 * 把一个"对话块"折算成工件的一个区块节点。折算不了（空文本 / 未注册 kind /
 * 还在流式中）时返回 null，由调用方跳过。
 *
 * 映射关系：
 *   - markdown → `text` 区块（对话里的文字原样带进页面）
 *   - chart    → `chart` 区块（数据原样保留，可在检视器里改标题 / 类型）
 *   - canvas   → `canvas` 区块
 *   - table    → `table` 区块
 *   - form     → 放弃（表单的接收方是对话，页面里没有对话）
 *   - component→ 用它的 blockKind 查 Registry，查不到就放弃（未注册的组件渲染不出来）
 *   - artifact → 交给 draftFromArtifactBlock（它可能是多块），这里不处理
 */
function nodeFromBlock(block: ParsedBlock): ArtifactBlockNode | null {
  switch (block.kind) {
    case "markdown": {
      const source = block.source.trim();
      // 纯空白的段落没有复用价值，跳过。
      if (!source) return null;
      return { id: nid("blk"), kind: "text", props: { source } };
    }

    case "chart":
      return {
        id: nid("blk"),
        kind: "chart",
        // 协议层的 kind / id 不进 props：工件节点自己有 id 和 kind，
        // 留在 props 里会让检视器多出两个不该被编辑的字段。
        props: stripProtocolKeys(block as unknown as Record<string, unknown>),
      };

    case "canvas":
      return {
        id: nid("blk"),
        kind: "canvas",
        props: stripProtocolKeys(block as unknown as Record<string, unknown>),
      };

    case "table":
      return {
        id: nid("blk"),
        kind: "table",
        props: stripProtocolKeys(block as unknown as Record<string, unknown>),
      };

    case "form":
      // 表单不适合转成工件：它的接收方是对话，而工件 / 发布页里没有对话，
      // 转过去只会得到一个填不了也提交不出去的死表单。
      return null;

    case "component": {
      // component 只是"引用另一个区块"的壳，真正能不能渲染取决于 blockKind 是否注册。
      if (!getBlock(block.blockKind)) return null;
      return {
        id: nid("blk"),
        kind: block.blockKind,
        props: (block.props ?? {}) as Record<string, unknown>,
      };
    }

    default:
      // pending（还没写完）与 artifact（走另一条路）都不在这里处理。
      return null;
  }
}

/**
 * 单个对话块 → 工件草稿。
 *
 * 这是"把对话里某个图表单独存成可复用积木"的路径：一个块 → 一个工件 →
 * 工作台里可编辑、可被页面引用。转出来的仍是同一个块，观感与尺寸不变。
 */
export function draftFromBlock(
  block: ParsedBlock,
  options: PromoteOptions = {},
): Partial<Artifact> | null {
  if (block.kind === "artifact") {
    return draftFromArtifactBlock(block, options);
  }

  const node = nodeFromBlock(block);
  if (!node) return null;

  return {
    name: options.name ?? inferName([node]),
    description: options.description ?? "",
    themeId: options.themeId,
    blocks: [node],
  };
}

/**
 * 一整条消息的所有块 → 一个工件（多个块）。
 *
 * 它做的是"收集"，不是"导出成一个页面文件"：文字变成 text 区块、
 * 图表变成 chart 区块，按对话里的原始顺序拼起来，每块仍是原来那个块
 * （渲染器相同、尺寸由 builtin-blocks 的图形外框统一限制在对话阅读宽度内）。
 * 于是得到的是一组**可以放进页面里展示的块**，而不是把对话压成一整页。
 *
 * 比起以前只认 ```artifact``` 围栏，这样普通回答里的文字与图表也能被收进来，
 * 不会只剩一副空壳。
 *
 * 全部块都折算不出来时返回 null（例如一条只有空白的消息）。
 */
export function draftFromBlocks(
  blocks: ParsedBlock[],
  options: PromoteOptions = {},
): Partial<Artifact> | null {
  const nodes: ArtifactBlockNode[] = [];

  for (const block of blocks) {
    if (block.kind === "artifact") {
      // 工件块本身就是一叠区块，展开后并入，而不是整体当一个节点。
      const draft = draftFromArtifactBlock(block);
      if (draft?.blocks) nodes.push(...draft.blocks);
      continue;
    }
    const node = nodeFromBlock(block);
    if (node) nodes.push(node);
  }

  if (nodes.length === 0) return null;

  return {
    name: options.name ?? inferName(nodes),
    description: options.description ?? "",
    themeId: options.themeId,
    blocks: nodes,
  };
}
