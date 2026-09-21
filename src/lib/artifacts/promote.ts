import { nid } from "@/lib/utils";
import { getBlock } from "@/lib/extensions/registry";
import type { ArtifactBlockT } from "@/lib/chat/blocks-schema";

import { normalizeBlocks } from "./normalize";
import type { Artifact, ArtifactBlockNode } from "./types";

/**
 * 「提升为工件」——把对话里的一段 artifact 块变成工作台里可精修的工件。
 *
 * 这是两条渲染路径的接缝，因此需要一点点容错：
 *   - 常规形态：payload 里带 blocks 数组（模型按系统提示词约定输出），
 *     用 normalizeBlocks 过滤掉未注册 / 结构不对的区块。
 *   - 回退形态：payload 本身就是单个区块的 props（模型偷懒时很常见），
 *     这时把它当作一个区块节点，kind 取 artifact 块自己声明的 blockKind。
 *
 * 两种形态都不成立（payload 为空且 blockKind 未注册）时返回 null，
 * 由调用方决定是否给出提示，而不是硬造一个空工件。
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
  }
  return "对话工件";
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
