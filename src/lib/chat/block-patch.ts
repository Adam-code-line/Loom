import { scanBlockSpans } from "./blocks-parser";
import type { ParsedBlock } from "./blocks-parser";
import { getBlock } from "@/lib/extensions/registry";

/**
 * 「把某个块改掉」的回调签名。
 *
 * 为什么要带上 messageId：块 id 里的偏移是**相对于那条消息**的，
 * 两条消息完全可能都有 `blk_chart_0`。只有气泡这一层知道自己在哪条消息里，
 * 所以由它来补上 messageId，上层（ChatPanel）才能定位到原文。
 */
export type PatchBlockFn = (
  messageId: string,
  blockId: string,
  props: Record<string, unknown>,
) => void;

/**
 * 就地编辑的回写：把某个块的新属性写回消息的**原文**（message.content）。
 *
 * 为什么必须写回原文，而不是只改内存里的块对象：
 *   1. `content` 是唯一事实来源——刷新页面、切走再回来都靠它重建。只改内存会丢。
 *   2. 自动保存（useConversationSync）比对的就是 messages 里的 content，
 *      改了它才会落库；服务端按 id upsert，编辑结果自然持久化。
 *   3. **下一轮模型看到的是 content**——用户在对话里把某个数改成 200，
 *      模型后续才知道"用户纠正过这个值"，否则它以为还是自己原来编的那个数。
 *
 * 定位方式：块 id 形如 `blk_chart_123` / `blk_md_123`，末尾数字就是该块在
 * content 里的**起始偏移**（见 blocks-parser：偏移跨帧稳定，所以拿它当 id）。
 * 于是"改哪个块"不需要全文匹配，直接按偏移定位那一段原文换掉即可。
 *
 * 段与段之间的空行不属于任何块，回写时原样保留（见 keepMargin）。
 */

/**
 * 把块的新 props 写回原文。
 *
 * - markdown 块：props.source 直接替换正文（保留首尾空行）
 * - 围栏块：props 合并进原 JSON 后再序列化（未知字段不丢，模型后来加的字段也保住）
 *
 * 找不到对应块 / JSON 坏了时**原样返回**，宁可不改也不要改坏整条消息。
 */
export function patchBlockContent(
  content: string,
  block: ParsedBlock,
  props: Record<string, unknown>,
): string {
  const at = offsetOf(block.id);
  if (at === null) return content;

  // 只从 id 取偏移；kind 直接用 block.kind——id 里那段是 `md` 而不是
  // `markdown`（解析器就是这么生成的），从 id 反推 kind 迟早对不上。
  const kind = block.kind;
  const span = scanBlockSpans(content).find(
    (s) => s.start === at && s.kind === kind,
  );
  if (!span) return content;

  let next: string;
  if (kind === "markdown") {
    next = typeof props.source === "string" ? props.source : span.raw;
  } else {
    let payload: unknown;
    try {
      payload = JSON.parse((span.body ?? "").trim());
    } catch {
      return content;
    }
    if (!payload || typeof payload !== "object") return content;
    next = serializeFence(kind, {
      ...(payload as Record<string, unknown>),
      ...props,
    });
  }

  return (
    content.slice(0, span.start) +
    keepMargin(span.raw, next) +
    content.slice(span.end)
  );
}

/**
 * 当前块的可编辑属性（不含协议层字段）。
 *
 * markdown 的正文、chart / canvas 的数据与坐标系、component 的 props、
 * scene3d 的场景参数——
 * 正好对应各 BlockSpec 的"内容层 schema"，于是检视器那套自动表单可以直接复用。
 * 拿不到（pending / artifact）返回 null，UI 据此不显示编辑入口。
 */
export function editableProps(block: ParsedBlock): Record<string, unknown> | null {
  switch (block.kind) {
    case "markdown":
      return { source: block.source };
    case "chart":
    case "canvas":
    case "table":
    case "form":
    // scene3d：caption / autoRotate 出常规控件；objects 数组走 FieldControl 递归；
    // camera 对象落 zodToFields 的 JSON 兜底控件。改完 patchBlockContent 原样回写。
    case "scene3d": {
      const { kind: _k, id: _i, ...rest } = block as unknown as Record<string, unknown>;
      return rest;
    }
    case "component": {
      // 委托编辑（docs/块编辑方案.md §3）：编辑面板的表单字段来自 component 的
      // 内容层 schema（blockKind + props 两个 key），所以这里必须返回**外层结构**
      // ——此前返回内层 payload，面板按外层 key 取值全落空，表现为
      // "Block Kind 空、Props 显示 null"（值其实一直都在，是取错了层）。
      const b = block as unknown as { blockKind?: unknown; props?: unknown };
      const blockKind = typeof b.blockKind === "string" ? b.blockKind : "";
      // 未注册的组件：渲染本身就是占位卡，编辑无从委托——不给编辑入口，
      // 而不是让用户面对一个改了也没用的表单。
      if (!getBlock(blockKind)) return null;
      return {
        blockKind,
        props: (b.props ?? {}) as Record<string, unknown>,
      };
    }
    default:
      // pending（还没写完）、artifact（内部是另一叠块）与 degraded（解析失败的
      // 只读提示，回写会把原文写坏）都不支持就地编辑
      return null;
  }
}

/**
 * 草稿 → 真正要写回的字段：与原 props 逐 key 深比较，只保留**变了的**。
 *
 * 为什么必须有这一步——编辑面板的 draft 是"原 props + 用户改动"的合集，
 * 直接整份写回会把表单控件的**幽灵默认值**灌进 payload：可选 number 字段
 * 原本不存在，控件显示 0，用户只是路过就把它写成 `scale: 0`（违反 schema，
 * 整块退化成源码）。diff 之后，没碰过的字段一个都不会被写回。
 *
 * 相等判定用 JSON 序列化比较：payload 值域是 JSON 兼容的，嵌套对象/数组
 * 都能比；JSON 控件里用户重新格式化的对象即使语义相同也会判"变了"——
 * 变了就写回，写回的又是等价值，无害。
 */
export function diffProps(
  original: Record<string, unknown>,
  draft: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(draft)) {
    if (!deepEqualJson(draft[key], original[key])) out[key] = draft[key];
  }
  return out;
}

/** JSON 语义的深比较：undefined 与"字段不存在"视为相等。 */
function deepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** 从块 id 里取出起始偏移：blk_chart_12 → 12。 */
function offsetOf(id: string): number | null {
  const m = /^blk_.+_(\d+)$/.exec(id);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/** 重新序列化围栏。kind 保留，方便人读原文；id 由解析器按偏移重写，不受影响。 */
function serializeFence(kind: string, payload: Record<string, unknown>): string {
  return `\`\`\`${kind}\n${JSON.stringify(payload, null, 2)}\n\`\`\``;
}

/**
 * 只替换原文的"内容部分"，保留首尾空白。
 *
 * markdown 段的 raw 是包含前后空行的整段文本（parseBlocks 渲染时 trim 过），
 * 若整段替换，块与块之间的空行会被吃掉，消息会挤成一坨。
 */
function keepMargin(raw: string, next: string): string {
  const lead = raw.length - raw.trimStart().length;
  const tail = raw.length - raw.trimEnd().length;
  return raw.slice(0, lead) + next + raw.slice(raw.length - tail);
}
