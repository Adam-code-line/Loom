import { parseBlocks } from "@/lib/chat/blocks-parser";
import type { ChatMessage } from "@/lib/chat/types";
import type { Artifact, ArtifactBlockNode } from "@/lib/artifacts/types";

/**
 * 数据库行 ↔ 应用对象的翻译层。
 *
 * 集中放在一个文件里，是为了让"存储细节"只泄漏到这一处：
 *   - 应用层用的是毫秒时间戳、`blocks: ArtifactBlockNode[]`、`undefined` 表示缺省；
 *   - 数据库用的是 DateTime、JSON 字符串、NULL。
 * 两边各自保持自己最自然的形态，转换规则写在一处，就不容易在某个路由里漏掉一次 parse。
 *
 * 这里刻意用结构化接口（而不是导入 @prisma/client 的生成类型）描述"行"，
 * 好处是 mapper 可以被单测直接喂普通对象，也不必等 prisma generate。
 */

/* ----------------------------- 工件 ----------------------------- */

export interface ArtifactRow {
  id: string;
  name: string;
  description: string;
  themeId: string;
  blocks: string;
  createdAt: Date;
  updatedAt: Date;
  publishedAt: Date | null;
  shareId: string | null;
}

/** 把 blocks 列解析成节点数组；任何损坏都退化为空数组而不是抛错。 */
export function parseBlockNodes(raw: string): ArtifactBlockNode[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isBlockNode);
  } catch {
    return [];
  }
}

function isBlockNode(value: unknown): value is ArtifactBlockNode {
  if (typeof value !== "object" || value === null) return false;
  const node = value as Record<string, unknown>;
  return (
    typeof node.id === "string" &&
    typeof node.kind === "string" &&
    typeof node.props === "object" &&
    node.props !== null
  );
}

export function toArtifact(row: ArtifactRow): Artifact {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    themeId: row.themeId,
    blocks: parseBlockNodes(row.blocks),
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    publishedAt: row.publishedAt ? row.publishedAt.getTime() : undefined,
    shareId: row.shareId ?? undefined,
  };
}

/** 写入用的字段集合（不含时间戳：交给数据库的 @default/@updatedAt 维护）。 */
export function artifactWriteData(artifact: Artifact) {
  return {
    id: artifact.id,
    name: artifact.name,
    description: artifact.description,
    themeId: artifact.themeId,
    blocks: JSON.stringify(artifact.blocks),
  };
}

/* ----------------------------- 消息 ----------------------------- */

export interface MessageRow {
  id: string;
  role: string;
  content: string;
  inputTokens: number | null;
  outputTokens: number | null;
  done: boolean;
  aborted: boolean;
  createdAt: Date;
}

export function toChatMessage(row: MessageRow): ChatMessage {
  const hasUsage = row.inputTokens !== null || row.outputTokens !== null;
  return {
    id: row.id,
    role: row.role === "assistant" ? "assistant" : "user",
    content: row.content,
    createdAt: row.createdAt.getTime(),
    usage: hasUsage
      ? { inputTokens: row.inputTokens ?? 0, outputTokens: row.outputTokens ?? 0 }
      : undefined,
    done: row.done,
    aborted: row.aborted || undefined,
  };
}

export function messageWriteData(conversationId: string, message: ChatMessage) {
  return {
    id: message.id,
    conversationId,
    role: message.role,
    content: message.content,
    inputTokens: message.usage?.inputTokens ?? null,
    outputTokens: message.usage?.outputTokens ?? null,
    done: message.done ?? true,
    aborted: message.aborted ?? false,
  };
}

/**
 * 从消息正文派生 Block 索引行。
 *
 * 注意方向性：**渲染永远读 content，不读这张表**。
 * content 是事实来源，Block 只是"为了让数据库能直接回答关于块的查询"而建的索引；
 * 因此解析规则升级后，历史消息重放会自动得到新结果，索引行重建一次即可对齐。
 */
export function deriveBlockRows(
  content: string,
): Array<{ kind: string; payload: string; ordinal: number }> {
  return parseBlocks(content).map((block, ordinal) => ({
    kind: block.kind,
    payload: JSON.stringify(block),
    ordinal,
  }));
}

/* ----------------------------- 杂项 ----------------------------- */

/** 用首条用户输入生成会话标题：截断到一眼能读完的长度，去掉换行。 */
export function titleFromPrompt(text: string, max = 24): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "新对话";
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** 生成分享 id：短、可读、无歧义字符（避免用户手抄时混淆 0/O、1/l）。 */
export function newShareId(): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < 10; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}
