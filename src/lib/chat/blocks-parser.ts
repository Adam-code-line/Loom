import { BlockSchema, type Block } from "./blocks-schema";
import { nid } from "@/lib/utils";

/**
 * 把 AI 输出的一段文本切成 Block[]。
 *
 * 规则：
 *   - 围栏 ```kind ... ``` 的 info string 第一个 token 是 kind
 *   - 支持的 kind：chart / canvas / artifact / component
 *   - 围栏内的内容是 JSON（trim 后 parse）
 *   - 围栏之间的纯文本段落拼接为 markdown
 *   - 校验失败（kind 不支持 / JSON 不合法 / schema 不匹配）→ 把整段围栏当 markdown
 *   - 完全没有围栏：返回单条 markdown 块
 *
 * 性能：每帧流式都会重跑一次，但 fenced regex + JSON.parse 是 O(n)，< 200 字符实测 < 1ms。
 * 上限保护由 markdown 渲染层的 RENDER_BUDGET 兜底；解析器本身不截断。
 */

const SUPPORTED_KINDS = new Set(["chart", "canvas", "artifact", "component"]);

// 匹配 ```kind\n...\n```，kind 由 [a-zA-Z][a-zA-Z0-9_-]* 限定
const FENCE_RE = /```([a-zA-Z][a-zA-Z0-9_-]*)[^\n]*\n([\s\S]*?)```/g;

export function parseBlocks(source: string): Block[] {
  if (!source) return [];

  const blocks: Block[] = [];
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  // 全局 regex 需要在循环外重置 lastIndex
  FENCE_RE.lastIndex = 0;
  while ((m = FENCE_RE.exec(source)) !== null) {
    const [whole, kindRaw, body] = m;
    const kind = kindRaw.toLowerCase();

    if (!SUPPORTED_KINDS.has(kind)) {
      // 不支持的 kind：跳过，让它并入 markdown 段。
      continue;
    }

    // 围栏前的文本：作为 markdown 块
    const before = source.slice(lastIndex, m.index).trim();
    if (before) {
      blocks.push({
        kind: "markdown",
        id: nid("blk"),
        source: before,
      });
    }

    // 尝试解析 JSON 并匹配 schema
    const parsed = tryParseFence(body, kind);
    if (parsed) {
      blocks.push(parsed);
    } else {
      // 解析失败：把整段围栏降级为 markdown，保留原始文本方便排查
      blocks.push({
        kind: "markdown",
        id: nid("blk"),
        source: whole,
      });
    }

    lastIndex = m.index + whole.length;
  }

  // 末尾剩余文本
  const after = source.slice(lastIndex).trim();
  if (after) {
    blocks.push({
      kind: "markdown",
      id: nid("blk"),
      source: after,
    });
  }

  // 退化：完全没有任何块时，至少给一个空 markdown，避免 MessageBubble 渲染空白
  if (blocks.length === 0) {
    blocks.push({ kind: "markdown", id: nid("blk"), source: "" });
  }

  return blocks;
}

/**
 * 把围栏体解析成对应 kind 的 Block。校验失败返回 null（由调用方决定降级策略）。
 */
function tryParseFence(body: string, kind: string): Block | null {
  let json: unknown;
  try {
    json = JSON.parse(body.trim());
  } catch {
    console.error(`[blocks-parser] ${kind} 围栏 JSON 解析失败`);
    return null;
  }

  // 容错：AI 偶尔把 canvas 围栏写成 [{"op":"rect",...},...]（裸 ops 数组）。
  // 对 canvas 来说这个数组本身就是完整内容，缺的只是外壳；
  // chart / artifact / component 的裸数组无法恢复元数据，不强包。
  if (Array.isArray(json)) {
    if (kind === "canvas") {
      console.warn(
        `[blocks-parser] canvas 围栏 body 是裸数组，已自动包成 { ops }（width/height 走默认 640x360）`,
      );
      json = { ops: json };
    } else {
      console.error(
        `[blocks-parser] ${kind} 围栏 body 是裸数组（schema 要求对象）`,
      );
      return null;
    }
  }

  if (!json || typeof json !== "object") {
    console.error(`[blocks-parser] ${kind} 围栏 JSON 不是对象`);
    return null;
  }
  // 强制 kind 与磁盘匹配：防 LLM 写错
  (json as Record<string, unknown>).kind = kind;
  if (!(json as Record<string, unknown>).id) {
    (json as Record<string, unknown>).id = nid("blk");
  }
  const result = BlockSchema.safeParse(json);
  if (!result.success) {
    console.error(
      `[blocks-parser] ${kind} 围栏 schema 校验失败：`,
      result.error.issues,
    );
    return null;
  }
  return result.data;
}