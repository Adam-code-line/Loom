# Canvas 围栏裸数组的解析容错

> 修复一次 schema 校验失败导致 canvas 整段退化为 markdown 的问题。改动集中在 `src/lib/chat/blocks-parser.ts`，单点修复 + 一处新的 `console.warn` 提示。

## 背景

`src/lib/chat/blocks-parser.ts` 负责把 AI 输出的一段文本切成 `Block[]`。其中 ` ```canvas ...``` ` 围栏的 body 期望是一段 JSON 对象，遵循 `CanvasBlockSchema`：

```ts
export const CanvasBlockSchema = z.object({
  kind: z.literal("canvas"),
  id: z.string(),
  width: z.number().default(640),
  height: z.number().default(360),
  ops: z.array(CanvasOpSchema), // ← required
});
```

系统提示词（`src/lib/chat/system-prompt.ts:34-35`）给出的示例也是完整包装好的对象：

```json
{"kind":"canvas","id":"v1","width":640,"height":360,"ops":[{"op":"rect","x":40,"y":40,"w":200,"h":80,"fill":"#eef2ff"}]}
```

## 现象

实际跑起来会在浏览器控制台稳定出现：

```
[blocks-parser] canvas 围栏 schema 校验失败： [{...},{...}]
```

其中 `[{...},{...}]` 是 Zod 的 `issues` 列表（**不是**原始 body），通常形如：

```
[
  {
    code: "invalid_type",
    expected: "array",
    received: "undefined",
    path: ["ops"]
  }
]
```

用户侧的表现：canvas 围栏**整段退化为普通文本**，没有任何图元被画出来。

## 根因

模型把围栏 body **直接写成裸数组**（只给出 `ops` 那部分），跳过了外层 `{kind, id, ops, ...}` 包装：

````
```canvas
[
  {"op":"rect","x":40,"y":40,"w":200,"h":80,"fill":"#eef2ff"},
  {"op":"text","x":60,"y":85,"text":"开始"}
]
```
````

`tryParseFence` 的执行步骤：

1. `JSON.parse(body)` → 拿到 `[ {...}, {...} ]`
2. `typeof [] === "object"` 且数组非空 → 绕过 `typeof !== "object"` 校验
3. 在数组对象上挂 `kind = "canvas"`、`id = "blk_xxx"`（JS 数组允许任意属性）
4. `BlockSchema.safeParse(...)` 按 `kind: "canvas"` 走到 `CanvasBlockSchema`
5. `CanvasBlockSchema` 要求 `ops` 必填 —— 数组上挂的 `kind/id` 不算 schema 字段，**裸数组里没有任何字段被映射到 `ops`**
6. schema 校验失败 → 围栏降级为 markdown

关键的设计盲区：`typeof [] === "object"` 是 true，原有的"必须是对象"校验没有拦截数组。

## 修复方案

最小改动：在 `tryParseFence` 进入 schema 校验之前，对裸数组 body 做**仅对 canvas 生效**的语义包装。

`src/lib/chat/blocks-parser.ts`：

```ts
function tryParseFence(body: string, kind: string): Block | null {
  let json: unknown;
  try {
    json = JSON.parse(body.trim());
  } catch {
    console.error(`[blocks-parser] ${kind} 围栏 JSON 解析失败`);
    return null;
  }

  // 容错：AI 偶尔把 canvas 围栏写成 [{"op":"rect",...},...]（裸 ops 数组）。
  // 对 canvas 来说这个数组本身就是完整内容，缺的只是外壳；
  // chart / artifact / component 的裸数组无法恢复元数据，不强包。
  if (Array.isArray(json)) {
    if (kind === "canvas") {
      console.warn(
        `[blocks-parser] canvas 围栏 body 是裸数组，已自动包成 { ops }（width/height 走默认 640x360）`,
      );
      json = { ops: json };
    } else {
      console.error(
        `[blocks-parser] ${kind} 围栏 body 是裸数组（schema 要求对象）`,
      );
      return null;
    }
  }

  if (!json || typeof json !== "object") {
    console.error(`[blocks-parser] ${kind} 围栏 JSON 不是对象`);
    return null;
  }
  // 强制 kind 与磁盘匹配：防 LLM 写错
  (json as Record<string, unknown>).kind = kind;
  if (!(json as Record<string, unknown>).id) {
    (json as Record<string, unknown>).id = nid("blk");
  }
  const result = BlockSchema.safeParse(json);
  if (!result.success) {
    console.error(
      `[blocks-parser] ${kind} 围栏 schema 校验失败：`,
      result.error.issues,
    );
    return null;
  }
  return result.data;
}
```

## 修复后的行为

| 围栏 body | 修复前 | 修复后 |
|---|---|---|
| 合法对象 `{kind:"canvas", id, ops:[...]}` | 正常 | 正常 |
| 裸数组 `[{...},{...}]`，kind=canvas | ❌ schema 失败 → 降级 markdown | ✅ 自动包成 `{ ops: [...] }`，`width/height` 走默认 `640/360` |
| 裸数组 `[{...},{...}]`，kind=其他 | ❌ 失败 | ❌ 失败（保留错误日志，便于排查） |
| `{ ops: [...] }` 漏 `kind` | ✅ 旧逻辑强制写入 kind，救回 | ✅ 同上 |
| 真正坏的 JSON（解析失败 / 字段类型错误） | ❌ 降级 | ❌ 降级（行为不变） |

包装操作产生一条 `console.warn`，方便观察实际触发频率与分布。

## 为什么只对 canvas 做容错

| kind | 裸数组的含义 | 能恢复吗 |
|---|---|---|
| `canvas` | 完整的 ops 列表 | ✅ 仅缺外壳 |
| `chart` | 仅有 `data`，缺 `xKey / yKeys / title` 等元数据 | ❌ 无法恢复 |
| `artifact` / `component` | 完全无法对应 schema | ❌ 同上 |

只有 canvas 的"裸数组 = 完整内容"是稳定可逆的。其他 kind 强包只会掩盖更大的问题，所以保持显式失败。

## 边界与未覆盖

- `ops` 数组里某一项 op 字段类型错（`x` 是字符串、漏 `op` 等）—— 仍走 schema 失败降级，**这是设计意图**：宁可降级也不要画出错的图
- 围栏 body 是 `{}`（空对象）—— 走 schema 失败降级，不会被裸数组分支误包
- 同一段文本里出现多个连续 canvas 围栏—— 每个独立走 `tryParseFence`，互不影响

## 验证步骤

1. 在对话里要求模型"画一个简单矩形 + 文字"（措辞上不主动引导包裹形式）
2. 期望控制台只出现一次 `console.warn`（`canvas 围栏 body 是裸数组，已自动包成 { ops }`）
3. canvas 块成功渲染，矩形 + 文字可见
4. 旧表现（修复前）：控制台出现 `schema 校验失败` 错误，canvas 整段退化为 markdown

## 相关文件

- `src/lib/chat/blocks-parser.ts` —— 修复位置（`tryParseFence`）
- `src/lib/chat/blocks-schema.ts` —— `CanvasBlockSchema` 与 `CanvasOpSchema` 定义
- `src/lib/chat/system-prompt.ts` —— 围栏协议说明（示例已正确包装）
- `docs/项目运作机制与块渲染管线.md` —— 块协议整体流程