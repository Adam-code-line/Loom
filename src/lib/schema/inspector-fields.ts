import { z, type ZodTypeAny } from "zod";

/**
 * Zod → 检视器字段定义。
 *
 * 这是"免写表单"的核心：区块作者只写 Zod schema，检视器自动长出可编辑控件。
 * 支持的 Zod 类型（覆盖 Loom 内置区块与常见扩展）：
 *
 *   ZodString    → 单行输入 / textarea（通过字段名或 description 判断是否多行）
 *   ZodNumber    → 数字输入（可选 min/max/step，从 schema 的检查里提取）
 *   ZodBoolean   → 开关
 *   ZodEnum      → 下拉选择
 *   ZodLiteral   → 只读展示
 *   ZodArray     → 可增删的列表；元素若是 object 则递归成字段组
 *   ZodOptional  → 标记为"可留空"
 *   ZodDefault   → 取默认值预填
 *
 * 不支持的类型会退化为"仅展示 JSON"，而不是抛错——保证任何第三方 schema 都能打开检视器。
 *
 * zod 4 升级（docs/06-工程与基础设施/上线前准备方案.md §7.1）：不再走 `_def.typeName` 私有
 * 内部（zod 4 已移除），改用公共判别字段 `schema.def.type`；description
 * 走 `.description` getter；number 的 min/max/step 从 `z.toJSONSchema`
 * 的输出里提取（zod 4 把检查挪进了内部 registry，JSON Schema 是官方出口）。
 */

export type FieldKind =
  | "string"
  | "textarea"
  | "number"
  | "boolean"
  | "enum"
  | "literal"
  | "array"
  | "json";

export interface FieldDef {
  /** 相对于当前对象层的 key。 */
  key: string;
  /** 展示名（由 key 转 Title Case，或从 schema.description 提取）。 */
  label: string;
  kind: FieldKind;
  /** schema.description 里的补充说明，展示在控件下方。 */
  hint?: string;
  /** 是否可留空（ZodOptional）。 */
  optional: boolean;
  /** 默认值（ZodDefault / 类型兜底）。 */
  defaultValue?: unknown;
  /** number 用 */
  min?: number;
  max?: number;
  step?: number;
  /** enum 用 */
  options?: string[];
  /** array 用：元素字段定义，以及元素是否为对象 */
  itemFields?: FieldDef[];
  itemKind?: FieldKind;
}

/* ----------------------- 内部工具 ----------------------- */

/**
 * 剥掉 Optional / Nullable / Default 三层壳。
 * description 在最外层壳上时（`.optional().describe("...")`）也要捞回来。
 */
function unwrap(schema: ZodTypeAny): {
  schema: ZodTypeAny;
  optional: boolean;
  defaultValue?: unknown;
  description?: string;
} {
  let current: ZodTypeAny = schema;
  let optional = false;
  let defaultValue: unknown;
  let description: string | undefined;

  // Optional / Nullable / Default 可以任意嵌套，循环剥壳
  for (let guard = 0; guard < 8; guard += 1) {
    // zod 4：description 是公共 getter（存内部 registry），壳上也可能有。
    const desc = (current as { description?: unknown }).description;
    if (!description && typeof desc === "string") description = desc;

    const def = current.def as { type?: string; innerType?: ZodTypeAny; defaultValue?: unknown };
    if (!def?.type) break;
    if (def.type === "optional" || def.type === "nullable") {
      optional = true;
      current = def.innerType!;
      continue;
    }
    if (def.type === "default") {
      optional = true;
      // zod 4 的 defaultValue 是值本身（zod 3 是工厂函数），两种都容一下。
      defaultValue =
        typeof def.defaultValue === "function" ? def.defaultValue() : def.defaultValue;
      current = def.innerType!;
      continue;
    }
    break;
  }
  return { schema: current, optional, defaultValue, description };
}

function titleCase(key: string): string {
  return key
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
}

/** 字段名启发式：这些名字多半是长文案，用 textarea 更合适。 */
const MULTILINE_HINTS = [
  "subtitle",
  "description",
  "desc",
  "body",
  "content",
  "text",
  "answer",
  "quote",
  "summary",
];

function isMultiline(key: string, hint?: string): boolean {
  const k = key.toLowerCase();
  if (MULTILINE_HINTS.some((h) => k.includes(h))) return true;
  return Boolean(hint && hint.length > 60);
}

/**
 * number 的 min/max/step：zod 4 的检查在内部 registry 里，公共出口是
 * `z.toJSONSchema`（minimum / maximum / multipleOf）。
 */
function extractNumberBounds(schema: ZodTypeAny): {
  min?: number;
  max?: number;
  step?: number;
} {
  const out: { min?: number; max?: number; step?: number } = {};
  try {
    const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as {
      minimum?: number;
      maximum?: number;
      multipleOf?: number;
    };
    if (typeof json.minimum === "number") out.min = json.minimum;
    if (typeof json.maximum === "number") out.max = json.maximum;
    if (typeof json.multipleOf === "number") out.step = json.multipleOf;
  } catch {
    // 转不了就没有边界，控件退化为普通数字输入。
  }
  if (out.step === undefined) out.step = Number.isInteger(out.min) ? 1 : 0.1;
  return out;
}

/** enum 的候选值：zod 4 统一存在 def.entries（对象）里。 */
function enumOptions(schema: ZodTypeAny): string[] {
  const entries = (schema.def as { entries?: Record<string, unknown> }).entries ?? {};
  return Object.values(entries)
    .filter((v) => typeof v === "string" || typeof v === "number")
    .map(String);
}

/* ----------------------- 主入口 ----------------------- */

/**
 * 把 ZodObject 的 shape 转成字段数组。
 * 非 object 或结构异常时返回空数组（检视器会退化为 JSON 编辑器）。
 */
export function zodToFields(schema: ZodTypeAny): FieldDef[] {
  const { schema: inner } = unwrap(schema);
  const def = inner.def as
    | { type?: string; shape?: Record<string, ZodTypeAny> }
    | undefined;
  if (!def || def.type !== "object" || !def.shape) return [];

  try {
    return Object.entries(def.shape).map(([key, fieldSchema]) =>
      toField(key, fieldSchema),
    );
  } catch {
    return [];
  }
}

/** 单个 Zod 类型 → FieldDef。 */
export function toField(key: string, schema: ZodTypeAny): FieldDef {
  const { schema: inner, optional, defaultValue, description } = unwrap(schema);
  const def = inner.def as
    | { type?: string; values?: unknown[]; element?: ZodTypeAny }
    | undefined;
  const hint = description;
  const base = {
    key,
    label: titleCase(key),
    hint,
    optional,
    defaultValue,
  };

  if (!def?.type) return { ...base, kind: "json" };

  switch (def.type) {
    case "string":
      return {
        ...base,
        kind: isMultiline(key, hint) ? "textarea" : "string",
      };

    case "number":
      return { ...base, kind: "number", ...extractNumberBounds(inner) };

    case "boolean":
      return { ...base, kind: "boolean", defaultValue: defaultValue ?? false };

    case "enum":
      return {
        ...base,
        kind: "enum",
        options: enumOptions(inner),
      };

    case "literal":
      return {
        ...base,
        kind: "literal",
        // zod 4：literal 的候选在 def.values 数组里。
        defaultValue: Array.isArray(def.values) ? def.values[0] : undefined,
      };

    case "array": {
      const itemRaw = def.element as ZodTypeAny | undefined;
      const { schema: itemInner } = itemRaw
        ? unwrap(itemRaw)
        : { schema: undefined as ZodTypeAny | undefined };
      const itemType = (itemInner?.def as { type?: string } | undefined)?.type;

      if (itemType === "object") {
        return {
          ...base,
          kind: "array",
          itemFields: zodToFields(itemInner!),
          itemKind: "json",
          defaultValue: defaultValue ?? [],
        };
      }
      // 元素不是标量也不是对象时（最常见的是 z.record —— 图表 / 表格的每一行
      // 就是 `z.record(z.string(), z.any())`），只能按 JSON 逐项编辑。
      //
      // 以前这里一律标成 string，于是那样的数组在检视器里每一项都渲染成
      // **一个空的单行输入框**（`<input value={对象}>` 拿到的是空串）——
      // 看着能改，一保存整行数据就被写成空字符串了。
      const scalar =
        itemType === "string" ||
        itemType === "number" ||
        itemType === "boolean" ||
        itemType === "enum" ||
        itemType === "literal";
      return {
        ...base,
        kind: "array",
        itemFields: [],
        itemKind: scalar
          ? itemType === "number"
            ? "number"
            : "string"
          : "json",
        defaultValue: defaultValue ?? [],
      };
    }

    default:
      return { ...base, kind: "json" };
  }
}

/**
 * 依据字段定义从 payload 里取值的辅助函数（带默认值兜底）。
 */
export function readFieldValue(
  payload: Record<string, unknown>,
  field: FieldDef,
): unknown {
  const raw = payload[field.key];
  if (raw !== undefined) return raw;
  if (field.defaultValue !== undefined) return field.defaultValue;
  switch (field.kind) {
    case "string":
    case "textarea":
    case "literal":
      return "";
    case "number":
      return field.min ?? 0;
    case "boolean":
      return false;
    case "enum":
      return field.options?.[0] ?? "";
    case "array":
      return [];
    default:
      return null;
  }
}
