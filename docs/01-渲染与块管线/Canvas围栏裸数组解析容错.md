# Canvas 围栏解析容错

> 状态：记录

> 记录 `tryParseFence` 在 canvas 围栏上的三次容错修复，分别处理"裸数组 body"、"CanvasOp 缺判别字段"、"line/arrow 字段名错位"三类 AI 常见的输出偏差。改动集中在 `src/lib/chat/blocks-parser.ts`。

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

export const CanvasOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("rect"),    x, y, w, h, fill?, stroke? }),
  z.object({ op: z.literal("circle"),  cx, cy, r, fill?, stroke? }),
  z.object({ op: z.literal("line"),    x1, y1, x2, y2, stroke? }),
  z.object({ op: z.literal("text"),    x, y, text, size=14, fill? }),
  z.object({ op: z.literal("arrow"),   x1, y1, x2, y2, stroke? }),
]);
```

系统提示词（`src/lib/chat/system-prompt.ts:35-36`）给出的示例也是完整包装好的对象：

```json
{"kind":"canvas","id":"v1","width":640,"height":360,"ops":[{"op":"rect","x":40,"y":40,"w":200,"h":80,"fill":"#F1F4F8"}]}
```

但 AI 实际输出时**频繁**偏离协议，导致 `tryParseFence` 触发 Zod 校验失败、整段围栏降级为 markdown。

---

## v1：围栏 body 是裸数组

### 现象

控制台稳定出现：

```
[blocks-parser] canvas 围栏 schema 校验失败： [{...}]
```

`[{...}]` 是 Zod 的 `issues` 列表（**不是**原始 body），通常只有一条：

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

### 根因

模型把 body 直接写成裸数组，跳过 `{kind, id, ops, ...}` 包装：

````
```canvas
[
  {"op":"rect","x":40,"y":40,"w":200,"h":80,"fill":"#eef2ff"},
  {"op":"text","x":60,"y":85,"text":"开始"}
]
```
````

`tryParseFence` 走的路径：

1. `JSON.parse` → `[ {...}, {...} ]`
2. `typeof [] === "object"` 跳过"必须是对象"校验
3. 在数组上挂 `kind = "canvas"`、`id = "blk_xxx"`（JS 数组允许任意属性）
4. `BlockSchema.safeParse(...)` 按 `kind: "canvas"` 走到 `CanvasBlockSchema`
5. `ops` 是 `required` 且无默认 —— 数组上挂的 `kind/id` 不算 schema 字段，**没有任何内容被映射到 `ops`**
6. 校验失败 → 整段降级为 markdown

关键盲区：`typeof [] === "object"` 为 true，原有的"非对象"校验没拦截数组。

### 修复

在 `tryParseFence` 进入 schema 校验前，对裸数组 body 做**仅对 canvas 生效**的语义包装：

```ts
if (Array.isArray(json)) {
  if (kind === "canvas") {
    console.warn(
      `[blocks-parser] canvas 围栏 body 是裸数组，已自动包成 { ops }（width/height 走默认 640x360）`,
    );
    json = { ops: json };
  } else {
    console.error(`[blocks-parser] ${kind} 围栏 body 是裸数组（schema 要求对象）`);
    return null;
  }
}
```

---

## v2：CanvasOp 缺 `op` 判别字段

### 现象

`v1` 修完后出现第二种失败，控制台：

```
[blocks-parser] canvas 围栏 schema 校验失败：
[{...},{...},{...},{...},{...},{...},{...},{...}]
```

**8 条 issue** 是关键线索 —— 几乎肯定不是缺 `ops` 字段（那种只有 1 条），而是 `ops` 数组里每个元素都因为判别字段问题被 Zod 拒绝。

### 根因

AI 写出"看起来像 CanvasOp 但没 `op` 字段"的对象。常见的三种形态：

1. **完全省略 `op`**，只给特征字段：

   ```json
   {"x":40,"y":40,"w":200,"h":80,"fill":"#eef2ff"}
   ```

2. **用 `type` 替代 `op`**（更符合"shape 类"直觉）：

   ```json
   {"type":"rect","x":40,"y":40,"w":200,"h":80}
   ```

3. **中文 / 长名 op**（受中文训练语料影响）：

   ```json
   {"op":"矩形","x":40,"y":40,"w":200,"h":80}
   ```

`CanvasOpSchema` 是按 `op` 判别的 discriminated union，缺 / 错 `op` 都会触发每个元素的 invalid_union issue —— 长度等于 `ops.length`。

### 修复

在 `tryParseFence` 注入 `kind/id` 之后、schema 校验之前，对 `canvas` 围栏的 `ops` 数组逐项做 `recoverCanvasOp`：

```ts
// 容错 2：CanvasOp 偶尔缺 op 判别字段（只给 {x,y,w,h} / {x1,y1,x2,y2}），
// 或用 type / kind 替代 op，或写中文/长名 op。逐项尝试恢复。
if (kind === "canvas") {
  const ops = (json as { ops?: unknown }).ops;
  if (Array.isArray(ops)) {
    (json as Record<string, unknown>).ops = ops.map(recoverCanvasOp);
  }
}
```

`recoverCanvasOp` 三步恢复：

```ts
function recoverCanvasOp(op: unknown): unknown {
  if (!op || typeof op !== "object") return op;
  const o = { ...(op as Record<string, unknown>) };

  // 1) 已有 op：归一（中文 / 长名 → schema 字面量）
  if (typeof o.op === "string") {
    const norm = normalizeOpName(o.op);
    if (norm) o.op = norm;
    return o;
  }

  // 2) 别名：type / kind → op（同样归一）
  for (const key of ["type", "kind"] as const) {
    if (typeof o[key] === "string") {
      const norm = normalizeOpName(o[key]);
      if (norm) { o.op = norm; delete o[key]; return o; }
    }
  }

  // 3) 字段推断（理论上互斥，优先级：text > circle > line > rect）
  if (typeof o.text === "string")      o.op = "text";
  else if ("cx" in o && "cy" in o && "r" in o) o.op = "circle";
  else if ("x1" in o && "x2" in o)     o.op = "line";   // line / arrow 同字段，缺省当 line
  else if ("w" in o && "h" in o)       o.op = "rect";

  return o;
}

function normalizeOpName(
  name: string,
): "rect" | "circle" | "line" | "text" | "arrow" | null {
  const k = name.toLowerCase().trim();
  switch (k) {
    case "rect": case "rectangle": case "矩形": case "长方形": return "rect";
    case "circle": case "圆": case "圆形":                      return "circle";
    case "line": case "直线": case "线":                        return "line";
    case "text": case "文字": case "文本":                      return "text";
    case "arrow": case "箭头":                                  return "arrow";
    default: return null;
  }
}
```

恢复失败（既无 op 别名、又无特征字段、或 op 值不可识别）的项会原样送进 schema，最终失败降级 —— **这是设计意图**，避免画出错的图。

---

## v3：line / arrow 字段名错位

### 现象

`v2` 修完后实际线上又遇到：

```
[blocks-parser] canvas 围栏 schema 校验失败： [{...},{...}]
原始 body: {"kind":"canvas","id":"cmp1","width":680,"height":400,"ops":[{"op":"text","x":40,"y":30,"text":"React vs Vue 核心差异","fill":"#1e293b"},{"op":"line","x":340,"y":60,"x2":340,"y2":370,"stroke":"#cbd5e1"},{…}]}
```

关键线索是 ops 数组里的 `line` 项：

```json
{"op":"line","x":340,"y":60,"x2":340,"y2":370,"stroke":"#cbd5e1"}
```

`op` 已经正确写了 `"line"`，但坐标用了 `(x, y, x2, y2)` —— 而 schema 要求 `(x1, y1, x2, y2)`。

### 根因

`CanvasOpSchema` 的 line / arrow 沿用数学记号 `x1, y1, x2, y2`（两点坐标），但 LLM 在自然语言训练里更倾向"起点 + 终点"的简化写法 `(x, y, x2, y2)`。两种命名都自洽，AI 几乎总是选后者。

`recoverCanvasOp` v2 只修了 `op` 字段本身，没修字段名，所以这条路径完全没救到 —— op 是合法 `"line"`、第一段 if 直接 return、字段保留 `(x, y, x2, y2)` → Zod 拒绝 → 降级 markdown。

### 修复

1. 新增 `remapLineFields(o)`：把 `(x, y, x2, y2)` 重命名为 `(x1, y1, x2, y2)`。仅当 `x1` 不存在时触发，避免误改合法数据。

   ```ts
   function remapLineFields(o: Record<string, unknown>): void {
     if (!("x1" in o) && "x" in o && "y" in o && "x2" in o && "y2" in o) {
       o.x1 = o.x;
       o.y1 = o.y;
       delete o.x;
       delete o.y;
     }
   }
   ```

2. 在 `recoverCanvasOp` 三处调用：
   - 已有 `op` 且归一后是 `line` / `arrow` → 重命名
   - 通过 `type` / `kind` 别名解析出 `line` / `arrow` → 重命名
   - 字段推断的新分支：`{x, y, x2, y2}` 无 op → 重命名并设 `op = "line"`

   ```ts
   // 字段推断新增分支
   } else if ("x" in o && "y" in o && "x2" in o && "y2" in o) {
     // AI 写 (x, y, x2, y2) 形式 line / arrow（缺省按 line 处理）
     o.x1 = o.x;
     o.y1 = o.y;
     delete o.x;
     delete o.y;
     o.op = "line";
   }
   ```

> 为什么只 remap line / arrow：rect / text 的 (x, y) 是**主坐标**不是端点，remap 会破坏语义；circle 用的是 (cx, cy, r)，根本不沾边。

---

## 副带改进：错误日志附 body 片段

之前所有错误日志只打 `issues`，无法看到 AI 实际写了什么。新增 `bodySnippet`：

```ts
const bodySnippet = body.length > 200 ? body.slice(0, 200) + "…" : body;
```

注入到所有 `console.error` 的尾部，下次再遇到未覆盖的失败模式可直接拷贝 body 排查。

---

## 修复后的整体行为

| 围栏 body | 修复前 | 修复后 |
|---|---|---|
| 合法对象 `{kind:"canvas", id, ops:[...]}` | 正常 | 正常 |
| 裸数组 `[{...},{...}]`，kind=canvas | ❌ schema 失败 → markdown | ✅ 自动包成 `{ ops: [...] }` |
| 裸数组，kind=其他 | ❌ 失败 | ❌ 失败（带 body 日志） |
| CanvasOp 用 `type` / `kind` 替代 `op` | ❌ schema 失败 | ✅ 恢复为 `op` |
| CanvasOp 写中文 / 长名（`"矩形"` / `"rectangle"`） | ❌ schema 失败 | ✅ 归一到 schema 字面量 |
| CanvasOp 完全缺 `op`，有特征字段（`{x,y,w,h}` / `{x1,y1,x2,y2}`） | ❌ schema 失败 | ✅ 按字段推断 |
| CanvasOp 完全缺 `op`，无特征字段 | ❌ schema 失败 | ❌ schema 失败（带 body 日志） |
| line / arrow 用 `(x, y, x2, y2)` 而非 `(x1, y1, x2, y2)` | ❌ schema 失败 | ✅ 字段重命名为 `(x1, y1, x2, y2)` |
| `{ ops: [...] }` 漏 `kind` | ✅ 旧逻辑强制写入 kind | ✅ 同上 |
| 真正坏的 JSON（解析失败） | ❌ 降级 | ❌ 降级（带 body 日志） |
| 字符串 / 数字 / null 等非对象 body | ❌ 降级 | ❌ 降级（带 body 日志） |

## 为什么只对 canvas 做容错

| kind | 修复对象 | 能恢复吗 |
|---|---|---|
| `canvas` | 裸数组 / 缺 op 的 op 项 | ✅ 都是稳定可逆的 |
| `chart` | 裸数组（缺 `xKey/yKeys/title` 等元数据） | ❌ 无法恢复 |
| `artifact` / `component` | 裸数组 | ❌ 同上 |

只有 canvas 的两种偏差在语义上是"自然省略"——schema 本身是完整的，恢复路径是确定性的；其他 kind 强包只会掩盖更大的问题，所以保持显式失败。

## 边界与未覆盖

- **类型强制**：`x` 写成字符串 `"40"` 而不是数字 `40` —— 仍走 schema 失败降级，不做自动 coerce（避免掩盖上游问题）
- **未知 op 名**：恢复分支里 `normalizeOpName` 返回 null 时原样透传，最终让 Zod 报错并降级
- **空对象 body** `{}`：走到 `ops` 缺失分支，降级
- **嵌套数组** `[[...],[...]]`：v1 的裸数组包装会把 `ops` 包成数组的数组，每个内层数组都会被 Zod 拒绝（N 条 issue），最终降级

## 验证步骤

1. 让模型"画一个简单矩形 + 文字"（不主动引导协议细节）
2. **v1 触发**：模型输出裸数组 → 控制台 1 条 `console.warn`（"已自动包成 { ops }"），canvas 渲染成功
3. **v2 触发**：模型输出 `{x,y,w,h,...}` / `{type:"rect",...}` / `{"op":"矩形",...}` → 控制台无任何 error，canvas 渲染成功
4. **v3 触发**：模型输出 `{"op":"line","x":...,"y":...,"x2":...,"y2":...}` 或等价无 op 形式 → 控制台无任何 error，canvas 渲染成功
5. **未覆盖**：模型输出真正坏的 JSON → 控制台 1 条 `console.error`，附带 body 片段前 200 字
6. 旧表现（修复前）：控制台 `schema 校验失败` + N 条 issue，canvas 整段退化为 markdown

## 相关文件

- `src/lib/chat/blocks-parser.ts` —— 修复位置（`tryParseFence` + `recoverCanvasOp` + `remapLineFields` + `normalizeOpName`）
- `src/lib/chat/blocks-schema.ts` —— `CanvasBlockSchema` 与 `CanvasOpSchema` 定义
- `src/lib/chat/system-prompt.ts` —— 围栏协议说明（示例已正确包装）
- `docs/01-渲染与块管线/项目运作机制与块渲染管线.md` —— 块协议整体流程