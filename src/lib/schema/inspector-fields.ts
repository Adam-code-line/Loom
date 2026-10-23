import type { ZodTypeAny } from "zod";

/**
 * Zod → 检视器字段定义。
 *
 * 这是"免写表单"的核心：区块作者只写 Zod schema，检视器自动长出可编辑控件。
 * 支持的 Zod 类型（覆盖 Loom 内置区块与常见扩展）：
 *
 *   ZodString    → 单行输入 / textarea（通过字段名或 description 判断是否多行）
 *   ZodNumber    → 数字输入（可选 min/max/step，从 .min()/.max() 里提取）
 *   ZodBoolean   → 开关
 *   ZodEnum      → 下拉选择
 *   ZodLiteral   → 只读展示
 *   ZodArray     → 可增删的列表；元素若是 object 则递归成字段组
 *   ZodOptional  → 标记为"可留空"
 *   ZodDefault   → 取默认值预填
 *
 * 不支持的类型会退化为"仅展示 JSON"，而不是抛错——保证任何第三方 schema 都能打开检视器。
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

function unwrap(schema: ZodTypeAny): {
  schema: ZodTypeAny;
  optional: boolean;
  defaultValue?: unknown;
} {
  let current: ZodTypeAny = schema;
  let optional = false;
  let defaultValue: unknown;

  // ZodOptional / ZodNullable / ZodDefault 可以任意嵌套，循环剥壳
  for (let guard = 0; guard < 8; guard += 1) {
    const def = getDef(current);
    if (!def) break;
    if (def.typeName === "ZodOptional" || def.typeName === "ZodNullable") {
      optional = true;
      current = def.innerType as ZodTypeAny;
      continue;
    }
    if (def.typeName === "ZodDefault") {
      optional = true;
      try {
        defaultValue = (def.defaultValue as () => unknown)();
      } catch {
        defaultValue = undefined;
      }
      current = def.innerType as ZodTypeAny;
      continue;
    }
    break;
  }
  return { schema: current, optional, defaultValue };
}

interface RawZodDef {
  typeName?: string;
  innerType?: unknown;
  type?: unknown;
  shape?: unknown;
  values?: readonly string[];
  value?: unknown;
  checks?: Array<{ kind: string; value?: number }>;
  defaultValue?: unknown;
  description?: string;
}

function getDef(schema: ZodTypeAny): RawZodDef | null {
  const maybe = schema as unknown as { _def?: RawZodDef };
  return maybe._def ?? null;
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

function extractNumberBounds(def: RawZodDef): {
  min?: number;
  max?: number;
  step?: number;
} {
  const out: { min?: number; max?: number; step?: number } = {};
  const checks = def.checks ?? [];
  for (const c of checks) {
    if (c.kind === "min" && typeof c.value === "number") out.min = c.value;
    if (c.kind === "max" && typeof c.value === "number") out.max = c.value;
    if (c.kind === "multipleOf" && typeof c.value === "number") out.step = c.value;
  }
  if (out.step === undefined) out.step = Number.isInteger(out.min) ? 1 : 0.1;
  return out;
}

/* ----------------------- 主入口 ----------------------- */

/**
 * 把 ZodObject 的 shape 转成字段数组。
 * 非 object 或结构异常时返回空数组（检视器会退化为 JSON 编辑器）。
 */
export function zodToFields(schema: ZodTypeAny): FieldDef[] {
  const { schema: inner } = unwrap(schema);
  const def = getDef(inner);
  if (!def || def.typeName !== "ZodObject") return [];

  const shapeFn = def.shape as (() => Record<string, ZodTypeAny>) | undefined;
  if (typeof shapeFn !== "function") return [];

  let shape: Record<string, ZodTypeAny>;
  try {
    shape = shapeFn();
  } catch {
    return [];
  }

  return Object.entries(shape).map(([key, fieldSchema]) =>
    toField(key, fieldSchema),
  );
}

/** 单个 Zod 类型 → FieldDef。 */
export function toField(key: string, schema: ZodTypeAny): FieldDef {
  const { schema: inner, optional, defaultValue } = unwrap(schema);
  const def = getDef(inner);
  const hint = def?.description;
  const base = {
    key,
    label: titleCase(key),
    hint,
    optional,
    defaultValue,
  };

  if (!def) return { ...base, kind: "json" };

  switch (def.typeName) {
    case "ZodString":
      return {
        ...base,
        kind: isMultiline(key, hint) ? "textarea" : "string",
      };

    case "ZodNumber":
      return { ...base, kind: "number", ...extractNumberBounds(def) };

    case "ZodBoolean":
      return { ...base, kind: "boolean", defaultValue: defaultValue ?? false };

    case "ZodEnum":
      return {
        ...base,
        kind: "enum",
        options: [...(def.values ?? [])].map(String),
      };

    case "ZodNativeEnum": {
      const values =
        (def.values as unknown as Record<string, unknown> | undefined) ?? {};
      return {
        ...base,
        kind: "enum",
        options: Object.values(values)
          .filter((v) => typeof v === "string" || typeof v === "number")
          .map(String),
      };
    }

    case "ZodLiteral":
      return {
        ...base,
        kind: "literal",
        defaultValue: def.value,
      };

    case "ZodArray": {
      const itemRaw = def.type as ZodTypeAny;
      const { schema: itemInner } = unwrap(itemRaw);
      const itemDef = getDef(itemInner);

      if (itemDef?.typeName === "ZodObject") {
        return {
          ...base,
          kind: "array",
          itemFields: zodToFields(itemInner),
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
      const itemType = itemDef?.typeName;
      const scalar =
        itemType === "ZodString" ||
        itemType === "ZodNumber" ||
        itemType === "ZodBoolean" ||
        itemType === "ZodEnum" ||
        itemType === "ZodLiteral";
      return {
        ...base,
        kind: "array",
        itemFields: [],
        itemKind: scalar
          ? itemType === "ZodNumber"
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
