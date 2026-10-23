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
