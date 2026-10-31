import { listBlocks } from "@/lib/extensions/registry";
import { zodToFields } from "@/lib/schema/inspector-fields";
import type { FieldDef } from "@/lib/schema/inspector-fields";

/**
 * 区块目录：从中央 Registry 动态生成的"可用区块清单"。
 *
 * 存在的意义是让系统提示词不写死。工作台左栏要让模型能"新增一个区块"，
 * 它就必须知道当前注册了哪些 kind、每个 kind 的 props 长什么样。
 * 这些信息本来就在 BlockSpec.schema（Zod）里，复用它即可——而且和检视器同源：
 * 检视器把 schema 变成表单，这里把 schema 变成一行签名，两边永远不会漂移。
 *
 * 只导出 category === "layout" 的区块：markdown / chart / canvas / component
 * 是对话渲染壳，不是"可插入页面的积木"，出现在目录里只会干扰模型。
 */

export interface BlockCatalogEntry {
  kind: string;
  label: string;
  /** 一行式 props 签名，例如 `title: string、align: center|left`。 */
  sketch: string;
}

/** 单个字段压成签名；数组若元素是对象则递归展开，模型据此能拼出合法结构。 */
function fieldSketch(field: FieldDef): string {
  const optional = field.optional ? "?" : "";
  const head = `${field.key}${optional}`;

  switch (field.kind) {
    case "enum":
      return `${head}: ${(field.options ?? []).join("|")}`;
    case "number":
      return `${head}: number`;
    case "boolean":
      return `${head}: boolean`;
    case "literal":
      return `${head}: ${String(field.defaultValue ?? "")}`;
    case "array":
      return field.itemFields && field.itemFields.length > 0
        ? `${head}: { ${field.itemFields.map(fieldSketch).join("; ")} }[]`
        : `${head}: ${field.itemKind ?? "string"}[]`;
    default:
      return `${head}: string`;
  }
}

/** 当前注册的全部"页面积木"。注册顺序即展示顺序（与区块库一致）。 */
export function listLayoutBlockEntries(
  /** 只要这几个 kind；省略则全部。按需注入时用（见 block-examples）。 */
  only?: string[],
): BlockCatalogEntry[] {
  return listBlocks()
    .filter(
      (spec) =>
        spec.category === "layout" && (!only || only.includes(spec.kind)),
    )
    .map((spec) => ({
      kind: spec.kind,
      label: spec.label,
      sketch: zodToFields(spec.schema).map(fieldSketch).join("、"),
    }));
}

/** 渲染成提示词里的多行清单。没有任何布局区块时返回一句明确说明。 */
export function describeLayoutBlocks(only?: string[]): string {
  const entries = listLayoutBlockEntries(only);
  if (entries.length === 0) {
    return "（当前没有注册任何布局区块）";
  }
  return entries
    .map((entry) => `- ${entry.kind}（${entry.label}）：${entry.sketch}`)
    .join("\n");
}

/* ------------------------- 组件块（component 围栏） ------------------------- */

/**
 * 有**专用围栏**的内置块：它们是 blocks-schema 里 discriminated union 的成员，
 * 每种都有独立的 info string（```chart / ```table …）。
 *
 * 把它们放进组件清单等于同一件事教了两种写法，模型会随机挑一种——
 * 而其中一种（走 component 再转一层 blockKind）明显更容易写错。
 */
const DEDICATED_FENCE_KINDS = new Set<string>([
  "markdown",
  "component",
  "artifact",
  "chart",
  "canvas",
  "table",
  "form",
]);

/**
 * 组件块超过这个数量时，清单退化成"索引行 + 按需给签名"。
 *
 * 理由：每一行签名都是从 Zod schema 压出来的完整字段表，10 个组件就是上千字，
 * 而扩展是开放式的——用户往 src/extensions 里丢几个块，提示词会跟着线性变长，
 * 模型还会被大量本次用不上的签名干扰。所以签名只在"本次可能真的用得上"时给
 * （命中意图的 kind，或注册表本身就很小）。索引行则永远全给，保证模型知道有哪些可选。
 */
const FULL_DETAIL_LIMIT = 6;

export interface ComponentCatalogEntry extends BlockCatalogEntry {
  /** BlockSpec.description：给模型看的"什么时候用它"。 */
  description: string;
}

/** 当前注册的、需要用 ```component 围栏调用的块。注册顺序即展示顺序。 */
export function listComponentBlockEntries(
  only?: string[],
): ComponentCatalogEntry[] {
  return listBlocks()
    .filter(
      (spec) =>
        !DEDICATED_FENCE_KINDS.has(spec.kind) &&
        (!only || only.includes(spec.kind)),
    )
    .map((spec) => ({
      kind: spec.kind,
      label: spec.label,
      description: spec.description,
      sketch: zodToFields(spec.schema).map(fieldSketch).join("、"),
    }));
}

/**
 * 渲染组件清单。
 *
 * @param detail 给哪些 kind 附上完整的 props 签名（按需注入的结果）。
 */
export function describeComponentBlocks(detail: string[] = []): string {
  const entries = listComponentBlockEntries();
  if (entries.length === 0) {
    return "（当前没有注册任何组件块）";
  }
  const fullDetail = entries.length <= FULL_DETAIL_LIMIT;
  return entries
    .map((entry) => {
      const head = `- ${entry.kind}｜${entry.label}：${entry.description}`;
      return fullDetail || detail.includes(entry.kind)
        ? `${head}\n  props：${entry.sketch}`
        : head;
    })
    .join("\n");
}
