import { getBlock } from "@/lib/extensions/registry";
import { nid } from "@/lib/utils";

import type { ArtifactBlockNode } from "./types";

/**
 * 把"模型产出的 blocks 数组"规范化成可信的 ArtifactBlockNode[]。
 *
 * 模型返回的结构不可全信：可能缺 id、kind 写成未注册的名字、props 不是对象。
 * 这里逐项过滤 + 补全，宁可丢掉一个坏区块，也不让整页渲染崩掉。
 */
export function normalizeBlocks(raw: unknown): ArtifactBlockNode[] {
  if (!Array.isArray(raw)) return [];
  const out: ArtifactBlockNode[] = [];

  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;

    const kind = typeof obj.kind === "string" ? obj.kind : null;
    if (!kind) continue;
    // 只接受已注册的 kind：未注册的区块在这里就被挡掉，
    // 而不是等到渲染阶段显示"未注册的区块"占位。
    if (!getBlock(kind)) continue;

    const props =
      obj.props && typeof obj.props === "object" && !Array.isArray(obj.props)
        ? (obj.props as Record<string, unknown>)
        : {};

    out.push({
      id: typeof obj.id === "string" && obj.id ? obj.id : nid("blk"),
      kind,
      props,
    });
  }

  return out;
}

/**
 * 从助手回复里抽取"待应用的页面提案"。
 *
 * 约定模型输出（见 lib/chat/system-prompt.ts 的块协议）：
 *   ```artifact
 *   {"kind":"artifact","id":"a1","blockKind":"page","payload":{"blocks":[...]}}
 *   ```
 * 只要 payload.blocks 里至少有一个合法区块，就认为这是一次有效提案。
 * 判定依据是 payload.blocks 本身，而不是 blockKind 的具体取值——
 * 模型给 page / workspace-page / landing 都应当被同一种方式处理。
 */
export function extractBlocksProposal(content: string): ArtifactBlockNode[] | null {
  const fenceMatch = content.match(/```artifact\s*([\s\S]*?)```/);
  if (!fenceMatch) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(fenceMatch[1].trim());
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;

  const payload = (parsed as { payload?: unknown }).payload;
  const rawBlocks =
    payload && typeof payload === "object"
      ? (payload as { blocks?: unknown }).blocks
      : undefined;

  const normalized = normalizeBlocks(rawBlocks);
  return normalized.length > 0 ? normalized : null;
}

/** 把围栏内容折叠成一行提示，避免大段 JSON 刷屏对话面板。 */
export function foldFences(content: string): string {
  return content
    .replace(/```(artifact|component|chart|canvas)\s*[\s\S]*?```/g, "〔已生成区块提案〕")
    .trim();
}
