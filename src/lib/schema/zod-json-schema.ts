import { z, type ZodTypeAny } from "zod";

/**
 * 把 Zod schema 转成 JSON Schema —— 用来告诉模型"工具的参数长什么样"。
 *
 * zod 4 升级后（docs/06-工程与基础设施/上线前准备方案.md §7.1）这层从 128 行手写遍历
 * 缩成了 `z.toJSONSchema()` 的薄壳。行为约定与旧版一致：
 *
 *   1. 这是**发给第三方 API 的描述**，不是校验依据——真正的校验在服务端
 *      用原 schema 做（见 /api/chat 的工具循环）。所以对转换不了的一律
 *      退化成 `{type:"object"}`（任意），最坏结果是模型自由发挥，而不是报错；
 *   2. `io: "input"` —— 工具参数是"模型要填的输入"，optional / 带默认值
 *      的字段不进 required（output 模式会把默认值应用掉，形状就变了）；
 *   3. `unrepresentable: "any"` —— 认不出的类型放开而不是抛错；
 *   4. 剥掉 `$schema`（2020-12 声明对各家网关是噪音，有的还挑剔）；
 *   5. 函数调用的参数本来就是一个对象：schema 本身不是 object 形态时
 *      （比如直接给了数组）包一层 `{ value: ... }`。
 */
export function zodToJsonSchema(schema: ZodTypeAny): Record<string, unknown> {
  let json: Record<string, unknown>;
  try {
    json = z.toJSONSchema(schema, {
      io: "input",
      unrepresentable: "any",
    }) as Record<string, unknown>;
  } catch {
    // 转换器拒绝了（循环引用之类）：放开，让服务端那份 Zod schema 兜底。
    return { type: "object" };
  }

  const { $schema: _drop, ...rest } = json;
  if (rest.type !== "object") {
    return { type: "object", properties: { value: rest } };
  }
  return rest;
}
