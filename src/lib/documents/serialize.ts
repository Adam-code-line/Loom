import { scanBlockSpans } from "@/lib/chat/blocks-parser";
import { getBlock, listBlocks } from "@/lib/extensions/registry";

/**
 * 结构编辑：块的删除 / 移动 / 插入，写回**原文**。
 *
 * 为什么不是"块数组 → 序列化回 md"（方案 §5.3 最初写的 `serializeBlocks`）：
 * 我们的事实来源是 content，块只是它的切片。所以"重排块"不需要把块还原成文本再拼，
 * 而是**把 already-markdown 的切片按新顺序拼回去**——
 * `scanBlockSpans()` 给出的 `raw` 本身就是那段 markdown（含未知字段、含原始缩进），
 * 因此这条路径天然无损：不重新序列化 JSON，就不会丢模型加的字段、也不会把
 * 两空格缩进改成四空格。真正需要"块 → md"的只有**新建**一个块（见 starterMarkdown）。
 *
 * 代价（说清楚，不藏着）：结构编辑会**规整块之间的空行**（统一成一个空行）。
 * 块内部一个字符都不动。这是"删掉一个块后不留双倍空行"必须付的账；
 * 只想改一块的内容时走 `patchBlockContent`（精确替换那一段，不碰排版）。
 */

const SEPARATOR = "\n\n";

/** 块 id 里的偏移：`blk_chart_12` → 12（与 block-patch 的约定一致）。 */
function offsetOf(blockId: string): number | null {
  const m = /^blk_.+_(\d+)$/.exec(blockId);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/**
 * 把原文切成"块文本"序列。
 *
 * 每段 trim 后再拼：`scanBlockSpans` 的 raw 会把块间空行归到前一段的尾部
 * （不然回写时定位会错），保留它们再拼就会越删空行越多。
 */
function sliceBlocks(content: string): string[] {
  return scanBlockSpans(content)
    .map((span) => span.raw.trim())
    .filter((raw) => raw.length > 0);
}

function join(blocks: string[]): string {
  return blocks.filter((block) => block.length > 0).join(SEPARATOR).trim();
}

/** 块在文档里的下标；找不到返回 -1。 */
export function blockIndex(content: string, blockId: string): number {
  const at = offsetOf(blockId);
  if (at === null) return -1;
  const spans = scanBlockSpans(content);
  const index = spans.findIndex((span) => span.start === at);
  if (index < 0) return -1;
  // 只保留有内容的块，保证下标与 sliceBlocks 对齐。
  return spans
    .slice(0, index + 1)
    .filter((span) => span.raw.trim().length > 0).length - 1;
}

/**
 * 整个文档的块按顺序拼回 md。
 *
 * 它同时是"规整"操作：原文里多余的空行会被收成一个。空文档返回空串。
 */
export function serializeBlocks(content: string): string {
  return join(sliceBlocks(content));
}

/** 删除一个块。找不到时原样返回（宁可不改，也不要改坏整篇）。 */
export function deleteBlock(content: string, blockId: string): string {
  const index = blockIndex(content, blockId);
  if (index < 0) return content;
  const blocks = sliceBlocks(content);
  blocks.splice(index, 1);
  return join(blocks);
}

/**
 * 上移 / 下移一块。
 *
 * 到边界时原样返回——按钮在这一层会被禁用，但纯函数也要自己挡一次
 * （将来别的地方直接调它时不该得到"把最后一块删掉"这种结果）。
 */
export function moveBlock(
  content: string,
  blockId: string,
  direction: -1 | 1,
): string {
  const index = blockIndex(content, blockId);
  if (index < 0) return content;
  const blocks = sliceBlocks(content);
  const target = index + direction;
  if (target < 0 || target >= blocks.length) return content;
  [blocks[index], blocks[target]] = [blocks[target], blocks[index]];
  return join(blocks);
}

/**
 * 把一块移到目标位置（拖拽排序的落点，P1）。
 *
 * `to` 语义是**移除自身之前**的目标下标（drop 时目标块在哪一格；
 * drop 到最后一块"之后"时 to 可以等于块数）。
 * 原地（to 等于自身下标或自身+1）原样返回，不重排。
 *
 * 为什么**一次 splice** 而不是逐格 `moveBlock`：中间态会把相邻的
 * markdown 段合并成一个块（markdown 段没有独立身份），第二格移动时
 * 旧 id 在新解析里就找不到了——跨 markdown 块的拖拽会静默失效
 * （verify/document-edits.test.ts 里有专门一条守着这个坑）。
 * splice 与 moveBlock 走同一套切片，空行规整行为一致。
 */
export function moveBlockTo(content: string, blockId: string, to: number): string {
  const from = blockIndex(content, blockId);
  if (from < 0) return content;
  const blocks = sliceBlocks(content);
  if (to < 0 || to > blocks.length) return content;
  const target = to > from ? to - 1 : to;
  if (target === from) return content;
  const [moved] = blocks.splice(from, 1);
  blocks.splice(target, 0, moved);
  return join(blocks);
}

/** 在末尾追加一段 markdown（插入新块走这里）。 */
export function appendBlock(content: string, markdown: string): string {
  return join([...sliceBlocks(content), markdown]);
}

/** 在某块之后插入一段 markdown；找不到就追加到末尾。 */
export function insertBlockAfter(
  content: string,
  blockId: string,
  markdown: string,
): string {
  const index = blockIndex(content, blockId);
  if (index < 0) return appendBlock(content, markdown);
  const blocks = sliceBlocks(content);
  blocks.splice(index + 1, 0, markdown);
  return join(blocks);
}

/* ----------------------- 新建块 ----------------------- */

/**
 * 新块的骨架文本。
 *
 * 骨架不是手写常量，而是各 BlockSpec 的 `example`——那份数据已经被
 * `verify/prompt-engineering.test.ts` 守着"必须通过自己的 schema"，
 * 所以插入的块**一定能渲染成富块**，不会一插进去就退化成源码文本。
 *
 * markdown 例外：它没有 example（正文本来就是自由文本），给一个占位小标题。
 */
export function starterMarkdown(kind: string): string | null {
  if (kind === "markdown") return "## 小标题\n\n正文";

  const spec = getBlock(kind);
  const example = spec?.example;
  if (!example || typeof example !== "object") return null;

  return `\`\`\`${kind}\n${JSON.stringify(example, null, 2)}\n\`\`\``;
}

export interface InsertableBlock {
  kind: string;
  label: string;
  /** 新块的骨架文本（就是会被写进 content 的那段）。 */
  markdown: string;
}

/**
 * 能作为**独立围栏**出现在正文里的 kind。
 *
 * 必须与 `blocks-parser.ts` 的 `SUPPORTED_KINDS` 对齐（多一个 → 插进去被当源码；
 * 少一个 → 明明能渲染却不在菜单里）。markdown 不在那张表里，因为它是"没有围栏的默认形态"。
 *
 * 注意 `listBlocks()` 还会返回 hero / features 这类**页面积木**：它们是 artifact 内部
 * 的区块（工件白名单），不是围栏 kind，插进稿子只会变成一段裸露的 JSON 文本。
 */
const DOC_KINDS = [
  "markdown",
  "chart",
  "canvas",
  "table",
  "form",
  "component",
  // scene3d：围栏 JSON 自包含（方案 docs/Three.js三维能力方案.md §3.1），
  // 骨架取 BlockSpec.example；three 由渲染器内部按需加载，插入菜单零成本。
  "scene3d",
] as const;

/**
 * 插入菜单能放哪些块：注册表里带可用 example 的围栏块。
 *
 * 为什么排除 artifact：它是"整页提案"（内部又是一叠 layout 块），
 * 插进一篇稿子里既读不通，也和"文档 = 稿子 / 工件 = 页面"的分工冲突。
 * 其余（含 form）都留着：form 在文档里按决策 #5 只读降级，但作为"表单长什么样"
 * 的静态说明仍有价值，由用户自己决定要不要插。
 */
export function insertableBlocks(): InsertableBlock[] {
  return DOC_KINDS.map((kind): InsertableBlock | null => {
    const spec = getBlock(kind);
    const markdown = starterMarkdown(kind);
    return spec && markdown ? { kind, label: spec.label, markdown } : null;
  }).filter((entry): entry is InsertableBlock => entry !== null);
}
