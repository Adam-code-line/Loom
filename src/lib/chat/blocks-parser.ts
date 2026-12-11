import { logEventOnce } from "@/lib/observability";
import {
  BlockSchema,
  type Block,
  type DegradedBlockT,
  type MarkdownBlockT,
} from "./blocks-schema";

/**
 * 把 AI 输出的一段文本切成 Block[]。
 *
 * 规则：
 *   - 围栏 ```kind ... ``` 的 info string 第一个 token 是 kind
 *   - 支持的 kind：chart / canvas / component / table / form / scene3d / source / whiteboard
 *   - 围栏内的内容是 JSON（trim 后 parse）
 *   - 围栏之间的纯文本段落拼接为 markdown
 *   - 校验失败（kind 不支持 / JSON 不合法 / schema 不匹配）→ 把整段围栏当 markdown
 *   - 完全没有围栏：返回单条 markdown 块
 *
 * 性能：流式期间每来一个 delta 就要重跑一次，且是对**整段累积文本**跑。
 * 正则扫描本身是 O(n) 但常数极小，真正的开销在围栏的 JSON.parse + Zod 校验——
 * 已定型的围栏不该每帧重跑，见下面的 BLOCK_CACHE。
 * 上限保护由 markdown 渲染层的 RENDER_BUDGET 兜底；解析器本身不截断。
 */

const SUPPORTED_KINDS = new Set([
  "chart",
  "canvas",
  "component",
  "table",
  "form",
  "scene3d",
  // source：引用来源（P2 §5.3）。只在对话流里有意义（回答引用了用户文档时），
  // 不进文档插入菜单（serialize.ts 的 DOC_KINDS 刻意不加它）。
  "source",
  // whiteboard：自由绘图白板（docs/02-3D与世界块/画板方案.md）。AI 通常产空白板邀请用户画；
  // elements 是 Excalidraw 场景 JSON 字符串，协议层只粗校验。
  "whiteboard",
]);

/**
 * 跨帧解析结果缓存。
 *
 * 流式输出时 parseBlocks 被调用得非常频繁（每个 delta 一次），
 * 但**只有最后一个块会随着文本增长而变化**，前面那些块的原文早已固定。
 * 每帧都把已定型的围栏重新 JSON.parse + Zod 校验一遍是纯浪费，
 * 而且每帧生成的新对象还会让 React 认为"块变了"，白白重渲染富组件。
 *
 * 于是按「消息 id + 起始偏移 + kind」缓存上一次的结果，只有原文真的变了才重新解析：
 *   - 省掉定型围栏的重复 JSON.parse + Zod；
 *   - 复用意味着**对象引用不变**，配合 React.memo，定型块连 re-render 都不会发生。
 *
 * key 用起始偏移而不是内容哈希：流式只会追加，偏移天然稳定；
 * 内容变化只发生在正在增长的那个块上，它会覆盖自己那一项，缓存因此不会无限膨胀。
 *
 * key 里带消息 id（分桶）是因为**偏移只在单条消息内唯一**：
 * 消息 A 和消息 B 都可以有"偏移 0 的 markdown 块"，不带消息 id 时它们会互相覆盖。
 * 有 raw 比对兜底，错了只是 miss、不会拿错块，但会白白丢掉命中率——
 * 而丢命中的时机恰好是"就地编辑一条历史消息"：改一个块要重解析整条消息，
 * 此时其余块本该全部命中缓存、从而完全不重渲染。
 * 不传 messageId 的调用（服务端建索引、回归脚本）退化进 "" 桶，行为与分桶前一致。
 *
 * 缓存是模块级的、纯函数式的（同样的输入必然同样的输出），
 * 因此跨消息、跨 SSR 请求共享都是安全的。
 */
const BLOCK_CACHE = new Map<string, { raw: string; block: Block | null }>();
const BLOCK_CACHE_MAX = 300;
/** 触顶时淘汰多少条。一次清一批而不是全清，理由见 putCache。 */
const BLOCK_CACHE_EVICT = 60;

function putCache(key: string, raw: string, block: Block | null): void {
  if (BLOCK_CACHE.size >= BLOCK_CACHE_MAX) {
    // Map 的迭代顺序就是插入顺序，因此前 N 个 key 就是最久没被写入的。
    //
    // 为什么不是 clear() 全清：全清会让**正在流式的那条消息**里所有已定型块
    // 在同一帧集体 miss，于是一帧之内要把整条消息的围栏全部重新 JSON.parse + Zod，
    // 表现为一次可感知的卡顿。淘汰一批则只让最老的（多半是早已滚出视口的
    // 历史消息）让位，正在用的那些不受影响。
    let remaining = BLOCK_CACHE_EVICT;
    for (const oldest of BLOCK_CACHE.keys()) {
      if (remaining-- <= 0) break;
      BLOCK_CACHE.delete(oldest);
    }
  }
  // 覆盖前先删：Map.set 一个已存在的 key 不会改变它的插入顺序，
  // 先删再插才能让"正在增长的块"（每帧都写）始终排在最前面，不被淘汰。
  BLOCK_CACHE.delete(key);
  BLOCK_CACHE.set(key, { raw, block });
}

// 匹配 ```kind\n...\n```，kind 由 [a-zA-Z][a-zA-Z0-9_-]* 限定
const FENCE_RE = /```([a-zA-Z][a-zA-Z0-9_-]*)[^\n]*\n([\s\S]*?)```/g;

/**
 * 块在原文里的区间（供"就地编辑回写"定位用）。
 *
 * 就地编辑要做的不是"全文正则替换"，而是"把某个块的那一段原文换掉"——
 * 所以必须知道它在 content 里的精确起止。切分规则与 parseBlocks 完全一致
 * （见函数内注释），否则改完的块会和自己错位。
 */
export interface BlockSpan {
  /** markdown 或围栏标注的 kind（chart / canvas / ...）。 */
  kind: string;
  start: number;
  end: number;
  /** 原文片段（含围栏符号 / 含首尾空白）。 */
  raw: string;
  /** 围栏体内的 JSON 原文，markdown 段为 undefined。 */
  body?: string;
}

/**
 * 扫出每个块在原文里的区间。
 *
 * 与 parseBlocks 共用同一套切分规则，两处若不一致会导致"编辑后块错位"，
 * 所以这里刻意把规则再写一遍并注明对应关系：
 *   - 不支持的 kind：**不推进 lastIndex**（并入 markdown），与 parseBlocks 的 continue 一致
 *   - 段与段之间的空白留在各自的 raw 里，回写时原样保留
 */
export function scanBlockSpans(content: string): BlockSpan[] {
  const spans: BlockSpan[] = [];
  if (!content) return spans;

  FENCE_RE.lastIndex = 0;
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = FENCE_RE.exec(content)) !== null) {
    const [whole, kindRaw, body] = m;
    const kind = kindRaw.toLowerCase();

    // 不支持的 kind：当普通文本，不推进 lastIndex（与 parseBlocks 一致）
    if (!SUPPORTED_KINDS.has(kind)) continue;

    if (m.index > lastIndex) {
      spans.push({
        kind: "markdown",
        start: lastIndex,
        end: m.index,
        raw: content.slice(lastIndex, m.index),
      });
    }
    spans.push({
      kind,
      start: m.index,
      end: m.index + whole.length,
      raw: whole,
      body,
    });
    lastIndex = m.index + whole.length;
  }

  if (lastIndex < content.length) {
    spans.push({
      kind: "markdown",
      start: lastIndex,
      end: content.length,
      raw: content.slice(lastIndex),
    });
  }
  return spans;
}

/**
 * 未闭合的围栏：```kind\n...（还没有收尾的 ```）。
 *
 * 流式输出时这是常态——模型正写到一半，围栏体必然不是合法 JSON。
 * 与其把它降级成 markdown 把裸 JSON 打给用户，不如标记成 pending，
 * 由渲染层显示骨架屏，等围栏闭合、解析成功后再换成真正的富组件。
 */
export interface PendingBlock {
  kind: "pending";
  id: string;
  /** 围栏标注的块类型（chart / canvas / component / scene3d…）。 */
  fenceKind: string;
  /** 已收到的围栏正文字符数，给用户一点"还在长"的进度感。 */
  received: number;
}

/** 解析结果：已定型的 Block，或还在流式中、尚未成型的 pending 占位。 */
export type ParsedBlock = Block | PendingBlock;

/** parseBlocks 的可选项。 */
export interface ParseOptions {
  /** 流式期间是否把未闭合的围栏标记成 pending（由渲染层显示骨架屏）。 */
  pending?: boolean;
  /**
   * 消息 id：缓存分桶用。传了就把这条消息的块缓存与其他消息隔开，
   * 不传则退化进公共桶（见 BLOCK_CACHE 的说明）。
   */
  messageId?: string;
}

export function parseBlocks(
  source: string,
  options?: ParseOptions,
): ParsedBlock[] {
  const allowPending = options?.pending ?? false;
  /** 缓存分桶。空串表示"公共桶"，行为与分桶之前完全一致。 */
  const bucket = options?.messageId ?? "";
  if (!source) return [];

  const blocks: ParsedBlock[] = [];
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
    if (before) blocks.push(reuseMarkdown(bucket, lastIndex, before));

    // 尝试解析 JSON 并匹配 schema（定型后走缓存，不再每帧重解析）。
    // 失败不再退回 markdown：产出 degraded 块，把"为什么没渲染"亮给用户
    // （以前原因只进 telemetry，用户看到的是一坨没有解释的 JSON 源码）。
    const parsed = reuseFence(bucket, m.index, kind, body);
    if (parsed.kind === "degraded" && allowPending) {
      // 流式期间坏围栏先给骨架屏（模型偶尔先补收尾符），定稿后再显 degraded
      blocks.push({
        kind: "pending",
        id: `blk_pending_${m.index}`,
        fenceKind: kind,
        received: body.length,
      });
    } else {
      blocks.push(parsed);
    }

    lastIndex = m.index + whole.length;
  }

  // 末尾剩余文本。流式期间这里可能是一个"只写了头、还没收尾"的围栏：
  // 优先识别成 pending 块，剩下的才当 markdown。
  const after = source.slice(lastIndex);
  const unclosed = allowPending ? findUnclosedFence(after) : null;

  if (unclosed) {
    const before = after.slice(0, unclosed.index).trim();
    if (before) blocks.push(reuseMarkdown(bucket, lastIndex, before));
    blocks.push({
      kind: "pending",
      // id 必须跨帧稳定：parseBlocks 每帧都重跑一次，若每次现生成 id，
      // 骨架屏会被当成新节点反复卸载重挂，shimmer 动画从头开始抽搐。
      // 围栏起点在整段文本里的位置是固定的，用它做 id 即可。
      id: `blk_pending_${lastIndex + unclosed.index}`,
      fenceKind: unclosed.kind,
      received: unclosed.body.length,
    });
  } else if (after.trim()) {
    blocks.push(reuseMarkdown(bucket, lastIndex, after.trim()));
  }

  // 退化：完全没有任何块时，至少给一个空 markdown，避免 MessageBubble 渲染空白
  if (blocks.length === 0) {
    blocks.push(reuseMarkdown(bucket, 0, ""));
  }

  return blocks;
}

/**
 * 取（或解析）一个 markdown 块。
 *
 * id 用**起始偏移**而不是随机 id：流式只会追加，同一个块的起始偏移永远不变，
 * 于是 id 跨帧稳定 —— React 的 key 就稳定，正在增长的块是"重渲染"而不是
 * "卸载重挂"（后者会让 react-markdown 每帧从头 parse、光标和滚动位置都会跳）。
 */
function reuseMarkdown(
  bucket: string,
  at: number,
  source: string,
): MarkdownBlockT {
  const key = `${bucket}|md:${at}`;
  const hit = BLOCK_CACHE.get(key);
  if (hit && hit.raw === source && hit.block?.kind === "markdown") {
    return hit.block;
  }
  const block: MarkdownBlockT = {
    kind: "markdown",
    id: `blk_md_${at}`,
    source,
  };
  putCache(key, source, block);
  return block;
}

/**
 * 取（或解析）一个围栏块。解析失败产出 degraded 块（也进缓存），
 * 避免每帧对同一段非法 JSON 反复 parse。
 */
function reuseFence(bucket: string, at: number, kind: string, body: string): Block {
  const key = `${bucket}|fence:${at}:${kind}`;
  const hit = BLOCK_CACHE.get(key);
  if (hit && hit.raw === body && hit.block) return hit.block;

  const block = tryParseFence(body, kind, at);
  putCache(key, body, block);
  return block;
}

/**
 * 在"主循环没消费掉的尾巴"里找未闭合的富块围栏。
 *
 * 取最后一个 ```：成对的围栏都已被主循环消费，剩下的若还有起始标记，
 * 它必然没有收尾（有收尾的话早就被 FENCE_RE 匹配走了）。
 * kind 不在支持列表里（比如模型正在写一段 ```ts 示例）时返回 null，
 * 让它按老样子当 markdown 渲染——普通代码块流式露出来是符合预期的。
 */
function findUnclosedFence(
  tail: string,
): { index: number; kind: string; body: string } | null {
  const index = tail.lastIndexOf("```");
  if (index === -1) return null;

  const m = /```([a-zA-Z][a-zA-Z0-9_-]*)[^\n]*\n?([\s\S]*)$/.exec(
    tail.slice(index),
  );
  if (!m) return null;

  const kind = m[1].toLowerCase();
  if (!SUPPORTED_KINDS.has(kind)) return null;

  return { index, kind, body: m[2] ?? "" };
}

/** degraded 块里保留的围栏原文上限：够看懂结构即可，超长截断。 */
const DEGRADED_SOURCE_MAX = 6000;

/**
 * 围栏解析失败 → degraded 块：原因 + 校验错误 + 原文，用户不用再"看 JSON 猜"。
 * reason 与 block.degraded 事件的 reason 一致，两边可以对着查。
 */
function degradedBlock(
  at: number,
  kind: string,
  body: string,
  reason: string,
  issues: string[],
): DegradedBlockT {
  const source =
    body.length > DEGRADED_SOURCE_MAX
      ? `${body.slice(0, DEGRADED_SOURCE_MAX)}\n…（原文过长，已截断）`
      : body;
  return {
    kind: "degraded",
    id: `blk_degraded_${at}`,
    blockKind: kind,
    reason,
    issues: issues.slice(0, 6),
    source,
  };
}

/**
 * 把围栏体解析成对应 kind 的 Block。解析失败返回 degraded 块（不再返回 null）。
 *
 * `at` 是该围栏在整段文本里的起始偏移，用来生成确定性 id。
 */
function tryParseFence(body: string, kind: string, at: number): Block {
  // 下面每一条失败路径都是一次降级：块渲染不成富组件。每处打一条事件
  // ——这是"围栏写得对不对"唯一的度量。用 logEventOnce：流式期间同一个
  // 围栏会被重解析多次，只记第一次。
  //
  // 只记结构与原因，**不记 body 内容**：观测事件里不应该出现用户数据
  // （表格里可能有姓名、金额）。排查靠 reason + issues（字段名 + 错误码）就够，
  // 真要看原文再临时打开也来得及。degraded 块的 issues 同样只带字段路径与
  // 消息，不带字段值。
  const degraded = (reason: string, extra: Record<string, unknown> = {}) =>
    logEventOnce(`${kind}:${at}:${body.length}`, "block.degraded", {
      kind,
      reason,
      chars: body.length,
      ...extra,
    });

  const text = body.trim();
  let json: unknown;
  let parseError: unknown = null;
  try {
    json = JSON.parse(text);
  } catch (e) {
    parseError = e;
  }

  if (parseError !== null) {
    // 语法错误的第二道：**语义明确的笔误**先修一次再说。
    //
    // 线上真实出现过（用户贴的块）：`"params":{"width":1,height:0.8,...}`
    // ——键名少了一半引号。整块因此降级成"JSON 语法错误"卡片，用户看到的是
    // "AI 又写坏了"，而实际上这份数据 100% 可恢复。
    //
    // 只修两类（其余如缺括号、单引号字符串一律不猜，直接降级）：
    //   1. 裸键名：`{ width:1 }` → `{ "width":1 }`
    //   2. 尾逗号：`[1,2,]` / `{"a":1,}` → 去掉
    // 扫描跳字符串字面量，所以正文里的 `注意: 这里` 不会被误改。
    const repaired = repairJsonSyntax(text);
    if (repaired !== null) {
      try {
        json = JSON.parse(repaired);
        console.warn(
          `[blocks-parser] ${kind} 围栏有笔误（裸键名 / 尾逗号），已自动修复后解析`,
        );
      } catch {
        // 修完还是不合法：按**原始**错误降级（"修复版"的报错对用户没有意义）
      }
    }
    if (json === undefined) {
      degraded("json_parse_failed");
      // 解析错误消息（"Unexpected token ... at position N"）对定位很有用，
      // 且不包含大段原文，可以给用户看。
      return degradedBlock(at, kind, body, "json_parse_failed", [
        (parseError instanceof Error ? parseError.message : "JSON 语法不合法").slice(0, 120),
      ]);
    }
  }

  // 容错 1：AI 偶尔把 canvas 围栏写成裸数组 [{"op":"rect",...},...]，
  // 缺的只是外壳。chart / component 的裸数组无法恢复元数据。
  if (Array.isArray(json)) {
    if (kind === "canvas") {
      console.warn(
        `[blocks-parser] canvas 围栏 body 是裸数组，已自动包成 { ops }（width/height 走默认 640x360）`,
      );
      json = { ops: json };
    } else {
      degraded("bare_array");
      return degradedBlock(at, kind, body, "bare_array", [
        `${kind} 的围栏体是裸数组：需要 { "kind": …, … } 外壳对象（只有 canvas 支持裸数组自动包装）`,
      ]);
    }
  }

  if (!json || typeof json !== "object") {
    degraded("not_an_object");
    return degradedBlock(at, kind, body, "not_an_object", [
      `围栏体不是 JSON 对象（收到的是 ${json === null ? "null" : typeof json}）`,
    ]);
  }
  // 强制 kind 与磁盘匹配：防 LLM 写错
  (json as Record<string, unknown>).kind = kind;
  // id 直接按"围栏起始偏移"生成，不再尊重 LLM 自带的 id：
  // 自带 id 每帧解析都会变（哪怕内容没变），会让 React key 漂移、块被反复重挂。
  (json as Record<string, unknown>).id = `blk_${kind}_${at}`;

  // 容错 2：CanvasOp 偶尔缺 op 判别字段（只给 {x,y,w,h} / {x1,y1,x2,y2}），
  // 或用 type / kind 替代 op，或写中文/长名 op。逐项尝试恢复。
  if (kind === "canvas") {
    const ops = (json as { ops?: unknown }).ops;
    if (Array.isArray(ops)) {
      (json as Record<string, unknown>).ops = ops.map(recoverCanvasOp);
    }
  }

  const result = BlockSchema.safeParse(json);
  if (!result.success) {
    // 只记字段名与错误码，不记值 —— 事件里不落用户内容。
    const issueTexts = result.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join(".") || "root"}:${i.code}`)
      .join(",");
    degraded("schema_invalid", { issues: issueTexts });
    // 给用户看的版本带 message（如"图例键必须是单个字符"），比错误码可读得多。
    return degradedBlock(at, kind, body, "schema_invalid", [
      ...result.error.issues.slice(0, 3).map((i) => {
        const path = i.path.join(".") || "根字段";
        return `${path}：${i.message}`.slice(0, 160);
      }),
    ]);
  }
  return result.data;
}

/**
 * 修两类**语义明确**的 JSON 笔误（只在 `JSON.parse` 失败后调用）：
 *   1. 裸键名：`{ width:1, height:0.8 }` → `{ "width":1, "height":0.8 }`
 *   2. 尾逗号：`[1,2,]` / `{"a":1,}` → 去掉
 *
 * 这两处之所以能安全修：它们只可能出现在**结构位置**（键名紧跟 `{` 或 `,`；
 * 尾逗号紧跟 `]` 或 `}`），而扫描会跳过字符串字面量——正文里的
 * `注意: 这里` 不会被误改。
 *
 * **不猜别的**：单引号字符串、缺括号、注释一律返回 null 走降级。猜错的代价是
 * "看起来渲染成功了，内容却是错的"，比降级更糟。
 */
function repairJsonSyntax(src: string): string | null {
  let out = "";
  let i = 0;
  let changed = false;
  let inString = false;

  while (i < src.length) {
    const ch = src[i]!;

    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += src[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    // 只有 `{` / `,` 之后才可能是"键名"或"尾逗号"，其余位置一个字都不动。
    if (ch === "{" || ch === ",") {
      let j = i + 1;
      let ws = "";
      while (j < src.length && /\s/.test(src[j]!)) {
        ws += src[j]!;
        j += 1;
      }
      // 尾逗号：`,` 之后（跳过空白）直接是 `}` / `]` → 丢掉这个逗号
      if (ch === "," && (src[j] === "}" || src[j] === "]")) {
        changed = true;
        i = j;
        continue;
      }
      out += ch + ws;
      i = j;
      // 裸键名：标识符紧跟冒号
      const ident = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i));
      if (ident) {
        let k = i + ident[0].length;
        let gap = "";
        while (k < src.length && /\s/.test(src[k]!)) {
          gap += src[k]!;
          k += 1;
        }
        if (src[k] === ":") {
          out += `"${ident[0]}"${gap}`;
          i = k;
          changed = true;
          continue;
        }
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return changed ? out : null;
}

/**
 * 恢复 CanvasOp 的 op 判别字段。
 *   - 已有 op：尝试归一（中文 / 长名 → schema 接受的字面量），归一失败保留原值让 schema 报
 *   - 别名 type / kind：转 op 后归一
 *   - 完全没有 op 但有特征字段：按字段推断
 *   - 推断不出来：原样返回，让 schema 报
 */
function recoverCanvasOp(op: unknown): unknown {
  if (!op || typeof op !== "object") return op;
  const o = { ...(op as Record<string, unknown>) };

  // 已有 op：尝试归一
  if (typeof o.op === "string") {
    const norm = normalizeOpName(o.op);
    if (norm) o.op = norm;
    // line / arrow 的字段名 AI 经常写成 (x, y, x2, y2) 而非 (x1, y1, x2, y2)，
    // 需要重命名（见 remapLineFields）。
    if (o.op === "line" || o.op === "arrow") {
      remapLineFields(o);
    }
    return o;
  }

  // 别名：type / kind → op
  for (const key of ["type", "kind"] as const) {
    if (typeof o[key] === "string") {
      const norm = normalizeOpName(o[key]);
      if (norm) {
        o.op = norm;
        delete o[key];
        if (o.op === "line" || o.op === "arrow") {
          remapLineFields(o);
        }
        return o;
      }
    }
  }

  // 字段推断（理论上互斥，优先级：text > circle > (x1,x2) > rect > (x,y,x2,y2)）
  if (typeof o.text === "string") {
    o.op = "text";
  } else if ("cx" in o && "cy" in o && "r" in o) {
    o.op = "circle";
  } else if ("x1" in o && "x2" in o) {
    o.op = "line"; // line / arrow 同字段，缺省当 line
  } else if ("w" in o && "h" in o) {
    o.op = "rect";
  } else if ("x" in o && "y" in o && "x2" in o && "y2" in o) {
    // AI 写 (x, y, x2, y2) 形式 line / arrow（缺省按 line 处理）
    o.x1 = o.x;
    o.y1 = o.y;
    delete o.x;
    delete o.y;
    o.op = "line";
  }

  return o;
}

/**
 * AI 经常把 line / arrow 写成 (x, y, x2, y2) 而非 (x1, y1, x2, y2)。
 * 命中时把 x/y 重命名为 x1/y1，x2/y2 保持；其他情况不动。
 * 仅在 x1 不存在时触发，避免误改合法数据。
 */
function remapLineFields(o: Record<string, unknown>): void {
  if (!("x1" in o) && "x" in o && "y" in o && "x2" in o && "y2" in o) {
    o.x1 = o.x;
    o.y1 = o.y;
    delete o.x;
    delete o.y;
  }
}

/**
 * 把 AI 写的 op 别名归一到 schema 接受的 5 个字面量之一，无法识别返回 null。
 */
function normalizeOpName(
  name: string,
): "rect" | "circle" | "line" | "text" | "arrow" | null {
  const k = name.toLowerCase().trim();
  switch (k) {
    case "rect":
    case "rectangle":
    case "矩形":
    case "长方形":
      return "rect";
    case "circle":
    case "圆":
    case "圆形":
      return "circle";
    case "line":
    case "直线":
    case "线":
      return "line";
    case "text":
    case "文字":
    case "文本":
      return "text";
    case "arrow":
    case "箭头":
      return "arrow";
    default:
      return null;
  }
}