import type { ZodTypeAny } from "zod";

/**
 * 把 Zod schema 转成 JSON Schema —— 用来告诉模型"工具的参数长什么样"。
 *
 * 为什么自己写而不装 zod-to-json-schema：
 *   1. 我们只需要覆盖块协议用到的那几种类型（string / number / boolean /
 *      enum / array / object / record / optional / default），几十行就够；
 *   2. 这是**发给第三方 API 的描述**，不是校验依据——真正的校验在服务端
 *      用原 schema 做（见 /api/chat 的工具循环）。所以这里对认不出的类型
 *      一律退化成 `{}`（任意），最坏结果是模型自由发挥，而不是报错。
 *
 * 与 lib/schema/inspector-fields.ts 的 zodToFields 是同一套取 def 的写法，
 * 两处保持一致的"剥壳"顺序（Optional / Nullable / Default）。
 */

interface RawZodDef {
  typeName?: string;
  innerType?: unknown;
  type?: unknown;
  shape?: unknown;
  values?: readonly unknown[];
  value?: unknown;
  description?: string;
}

function getDef(schema: ZodTypeAny): RawZodDef | null {
  const maybe = schema as unknown as { _def?: RawZodDef };
  return maybe._def ?? null;
}

/** 剥掉 Optional / Nullable / Default 三层壳，返回真正描述类型的那一层。 */
function unwrap(schema: ZodTypeAny): {
  schema: ZodTypeAny;
  description?: string;
} {
  let current = schema;
  let description: string | undefined;

  for (let guard = 0; guard < 8; guard += 1) {
    const def = getDef(current);
    if (!def) break;
    if (!description && typeof def.description === "string") {
      description = def.description;
    }
    if (def.typeName === "ZodOptional" || def.typeName === "ZodNullable") {
      current = def.innerType as ZodTypeAny;
      continue;
    }
    if (def.typeName === "ZodDefault") {
      current = def.innerType as ZodTypeAny;
      continue;
    }
    break;
  }
  return { schema: current, description };
}

/** 入口：始终返回一个 object 形态的 schema（函数调用的参数本来就是一个对象）。 */
export function zodToJsonSchema(schema: ZodTypeAny): Record<string, unknown> {
  const { schema: inner } = unwrap(schema);
  const def = getDef(inner);
  if (def?.typeName === "ZodObject") {
    const described = describe(inner) as Record<string, unknown>;
    return described.type === "object" ? described : { type: "object" };
  }
  // 不是对象（例如直接给了一个数组）：包一层，保证函数参数始终是对象。
  return { type: "object", properties: { value: describe(schema) } };
}

function describe(schema: ZodTypeAny): Record<string, unknown> {
  const { schema: inner, description } = unwrap(schema);
  const def = getDef(inner);
  const out: Record<string, unknown> = {};

  // describe() 里写的说明直接当字段说明给模型——这是教它正确填参数最省事的地方。
  if (description) out.description = description;

  switch (def?.typeName) {
    case "ZodString":
      out.type = "string";
      break;

    case "ZodNumber":
      out.type = "number";
      break;

    case "ZodBoolean":
      out.type = "boolean";
      break;

    case "ZodEnum": {
      const values = (def.values ?? []).map(String);
      // 有候选值时给 enum（模型照着选，出错率最低）；拿不到就退回 string。
      if (values.length > 0) out.enum = values;
      else out.type = "string";
      break;
    }

    case "ZodLiteral":
      out.enum = [def.value];
      break;

    case "ZodArray":
      out.type = "array";
      out.items = describe((def.type as ZodTypeAny | undefined) ?? inner);
      break;

    case "ZodObject": {
      const shape = (def.shape as (() => Record<string, ZodTypeAny>) | undefined)
        ?.call(null);
      const properties: Record<string, unknown> = {};
      const required: string[] = [];

      if (shape) {
        for (const [key, value] of Object.entries(shape)) {
          properties[key] = describe(value);
          // 只有"没有包 Optional / Default"的字段才算必填。
          const { schema: rawInner } = unwrap(value);
          const rawDef = getDef(value);
          const isOptional =
            rawDef?.typeName === "ZodOptional" ||
            rawDef?.typeName === "ZodDefault" ||
            rawDef?.typeName === "ZodNullable";
          if (!isOptional && rawInner) required.push(key);
        }
      }
      out.type = "object";
      out.properties = properties;
      if (required.length > 0) out.required = required;
      break;
    }

    case "ZodRecord":
      // 动态键（图表 / 表格的每一行）：只能说"一个对象，键值任意"。
      out.type = "object";
      out.additionalProperties = true;
      break;

    default:
      // 认不出来（z.any / z.union / ...）就放开：让模型自由填，
      // 服务端那份 Zod schema 才是真正的闸门。
      break;
  }

  return out;
}
