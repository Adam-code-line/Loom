/**
 * BlockNote ↔ Loom 文档内容 的互转层（编辑器升级方案 P2 §7.2/7.3）。
 *
 * 这是 P2 的命门，设计三原则：
 *
 *  1. **围栏不过 remark**。整份 content 先用 `scanBlockSpans`（与 parseBlocks
 *     同一套切分规则）切成"markdown 段"与"围栏段"：markdown 段才交给
 *     BlockNote 的 markdown 解析；围栏段整体装进自定义 `loomBlock` 节点，
 *     **原文逐字节存进 props.raw**。这样模型产出的类型化块永远原样还原，
 *     坏围栏（JSON 写坏）也只是原样躺在这里，看得见、可回源码模式修。
 *  2. **未编辑不重排**。remark 的往返会规整格式（列表符号、缩进、转义），
 *     对没动过的段落做这种规整是纯噪音。调用方用 `blocksFingerprint`
 *     对比编辑前后：没变就透传原文（逐字节），变了才走序列化输出。
 *  3. **进出都过这一个文件**。BlockNote 0.x 的 API 会变，升级时只动这里
 *     （方案 §9 风险表）。
 *
 * editor 是 `headless: true` 的模块级单例——只当"解析器/序列化器"用，
 * 不持有任何文档状态；真正的编辑器实例在 React 组件里另建。
 * 需要 DOM（markdown 解析走 HTML 管线），所以只在浏览器 / jsdom 里可用，
 * 服务端绝不 import 它的实际创建（惰性 getter 兜底）。
 */
import {
  BlockNoteEditor,
  BlockNoteSchema,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
} from "@blocknote/core";

import { scanBlockSpans, parseBlocks } from "@/lib/chat/blocks-parser";
import { normalizeMarkdownCodeFences } from "@/lib/code-highlight";

/** 自定义块在 BlockNote 文档里的 type 名。 */
export const LOOM_BLOCK_TYPE = "loomBlock";

/** 围栏段在编辑器内表示为该节点：kind / props JSON / 原文。 */
export const loomBlockPropSchema = {
  kind: { default: "" },
  data: { default: "" },
  raw: { default: "" },
} as const;

/** 围栏段在编辑器里渲染成什么（headless 用 no-op，React 版在组件文件里）。 */
const headlessLoomSpec = {
  config: {
    type: LOOM_BLOCK_TYPE,
    propSchema: loomBlockPropSchema,
    content: "none",
  },
  implementation: {
    render: () => ({
      dom: document.createElement("div"),
    }),
  },
} as const;

export const docSchema = new BlockNoteSchema({
  blockSpecs: { ...defaultBlockSpecs, [LOOM_BLOCK_TYPE]: headlessLoomSpec },
  inlineContentSpecs: defaultInlineContentSpecs,
  styleSpecs: defaultStyleSpecs,
});

export type DocEditor = (typeof docSchema)["BlockNoteEditor"];
export type DocBlockNode = (typeof docSchema)["Block"];

/**
 * 结构化转换只依赖这两个方法——React 侧的编辑器（另一个 schema 实例）
 * 同样满足，直接互通，不必跨 schema cast 类型。
 */
export interface DocConverter {
  tryParseMarkdownToBlocks(markdown: string): DocBlockNode[];
  blocksToMarkdownLossy(blocks: DocBlockNode[]): string;
}

/**
 * 围栏文本 → 平铺 payload（剥掉 kind/id 元字段）。
 * 块的载荷是平铺在 Block 上的（chart 块直接有 chartType/data 字段）。
 * slash 插入骨架、围栏段上 props 都用它。
 */
export function fencePayload(markdown: string): Record<string, unknown> {
  const parsed = parseBlocks(markdown, { messageId: "serialize" })[0];
  if (!parsed || parsed.kind === "markdown" || parsed.kind === "pending") return {};
  return Object.fromEntries(
    Object.entries(parsed).filter(([key]) => key !== "kind" && key !== "id"),
  );
}

/**
 * Block 载荷 → 围栏文本（fencePayload 的逆操作）。
 *
 * 表单保存（BlockEditPanel）改的是载荷，而序列化层输出围栏时只认
 * props.raw（逐字节保真命门）——所以保存必须**同时重建 raw**，否则
 * 下一次序列化会用旧 raw 把表单改的东西冲掉（实测故障：改完配置数据
 * "消失"）。kind/id 是运行时元字段，不进围栏，与 fencePayload 对称。
 */
export function blockToFence(block: { kind: string } & Record<string, unknown>): string {
  const payload = Object.fromEntries(
    Object.entries(block).filter(([key]) => key !== "kind" && key !== "id"),
  );
  return `\`\`\`${block.kind}\n${JSON.stringify(payload, null, 2)}\n\`\`\``;
}

let editorSingleton: DocEditor | null = null;

/** headless 转换器单例（惰性：SSR 图里被 import 也不会在服务端创建）。 */
export function getDocEditor(): DocEditor {
  if (!editorSingleton) {
    editorSingleton = BlockNoteEditor.create({ headless: true, schema: docSchema });
  }
  return editorSingleton;
}

export interface DocSegment {
  /** fence = 围栏段（逐字节保真）；md = markdown 段（走 BlockNote）。 */
  type: "fence" | "md";
  /** fence：原文（含围栏符号）；md：markdown 文本。 */
  text: string;
  /** fence 附带：块标注 kind 与解析出的 props（坏围栏时 props 为 null）。 */
  kind?: string;
  props?: Record<string, unknown> | null;
}

/**
 * 把整份文档切成段。scanBlockSpans 与 parseBlocks 同源（同一套切分规则），
 * 且已经把"markdown 段"也标成 kind="markdown" 的 span——直接按 kind 分流，
 * 任何不一致都会表现为"块错位"，两边共用一个函数就是防这个。
 */
export function splitDocSegments(content: string): DocSegment[] {
  const segments: DocSegment[] = [];

  for (const span of scanBlockSpans(content)) {
    if (span.kind === "markdown") {
      if (span.raw.trim()) segments.push({ type: "md", text: span.raw });
      continue;
    }
    segments.push({ type: "fence", text: span.raw, kind: span.kind, props: fencePayload(span.raw) });
  }

  if (segments.length === 0) segments.push({ type: "md", text: "" });
  return segments;
}

/**
 * content → BlockNote 文档。围栏段装进 loomBlock 节点，markdown 段走
 * BlockNote 内建解析。解析失败抛错由调用方接（组件里回落源码模式）。
 */
export function contentToBnBlocks(editor: DocConverter, content: string): DocBlockNode[] {
  const blocks: DocBlockNode[] = [];
  for (const segment of splitDocSegments(content)) {
    if (segment.type === "fence") {
      blocks.push({
        type: LOOM_BLOCK_TYPE,
        props: {
          kind: segment.kind ?? "",
          data: JSON.stringify(segment.props ?? {}),
          raw: segment.text,
        },
      } as unknown as DocBlockNode);
      continue;
    }
    // 围栏语言先归一化：BlockNote 遇到不认识的 info 会直接 throw，
    // 文档里一个 ```\ / ```prisma 就能把整页编辑器带崩（实测故障）。
    const md = normalizeMarkdownCodeFences(segment.text.replace(/[\r\n]+$/, ""));
    if (!md.trim()) continue;
    for (const block of editor.tryParseMarkdownToBlocks(md)) blocks.push(block);
  }
  return blocks.length > 0 ? blocks : ([{ type: "paragraph" }] as DocBlockNode[]);
}

/**
 * BlockNote 文档 → content。围栏节点取回 props.raw（逐字节），其余连续
 * 节点分组走 BlockNote 的 markdown 序列化。各段以空行拼接——编辑后的
 * 输出是规整形态，原文保真靠"未编辑透传"（fingerprint 对比）不靠这里。
 */
export function bnBlocksToDoc(editor: DocConverter, blocks: DocBlockNode[]): string {
  const parts: string[] = [];
  let group: DocBlockNode[] = [];

  const flush = () => {
    if (group.length === 0) return;
    const md = editor.blocksToMarkdownLossy(group).trim();
    if (md) parts.push(md);
    group = [];
  };

  for (const block of blocks) {
    if (block.type === LOOM_BLOCK_TYPE) {
      flush();
      const raw = String(block.props?.raw ?? "").trim();
      if (raw) parts.push(raw);
      continue;
    }
    group.push(block);
  }
  flush();

  return parts.join("\n\n");
}

/** 去掉自动生成的 id 后的稳定指纹：判断"用户到底动没动"用的。 */
export function blocksFingerprint(blocks: DocBlockNode[]): string {
  return JSON.stringify(blocks, (key, value) => (key === "id" ? undefined : value));
}
