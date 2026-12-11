# AI 是如何决定"渲染什么"的

> 状态：记录

> 本文回答两个看似简单但容易混淆的问题：
>
> 1. 模型怎么知道**应该输出哪种围栏**（chart / canvas / artifact / component）？
> 2. 模型怎么知道**每个围栏里的 JSON 该填什么字段、什么值**？
>
> 以及一个常见的误解澄清：**"AI 在收到文本时就知道哪些要可视化"这种说法对了一半——模型并没有任何"渲染接收通道"，它只是被提示词教会了一种文本约定，真正把约定变成事实的是下游解析与渲染框架**。
>
> 代码示例均摘自当前 `main` 分支，标注了出处文件。

---

## 目录

1. [核心结论：模型是生产者，不是接收者](#1-核心结论模型是生产者不是接收者)
2. [模型"知道"的唯一渠道：动态系统提示词](#2-模型知道的唯一渠道动态系统提示词)
3. [路由完全是前端的事：三道硬闸门](#3-路由完全是前端的事三道硬闸门)
   - 3.1 第一道：正则扫围栏
   - 3.2 第二道：Zod 校验 + 强制覆写 kind/id
   - 3.3 第三道：switch 分发 + 类型自动收窄
4. [完整例子：用户问"画一张 Q1–Q4 营收柱状图"](#4-完整例子用户问画一张-q1q4-营收柱状图)
5. [谁决定什么的对照表](#5-谁决定什么的对照表)
6. [设计哲学：模型视角朴素 vs 框架视角结构化](#6-设计哲学模型视角朴素-vs-框架视角结构化)
7. [延伸：两个常被问到的边界问题](#7-延伸两个常被问到的边界问题)
8. [知识点清单](#8-知识点清单)

---

## 1. 核心结论：模型是生产者，不是接收者

最常见的误解是：模型"收到"一段文本，然后做分类、决定哪些要可视化。但 Loom 的架构里**没有任何"渲染分发"通道喂给模型**。

模型只看到两样东西：

- **System prompt**：`buildChatSystemPrompt()` 拼出来的那一大段
- **User 消息**：用户在输入框敲的字

它要做的就是**逐 token 自回归生成一段普通文本**——而那段文本里碰巧包含了 `` ```chart ... ``` ``、`` ```canvas ... ``` ``、`` ```artifact ... ``` `` 这种带 info string 的 Markdown 围栏。

**"决定渲染"这个动作根本不是模型做的——是前端解析器对模型输出的事后解析。**

```
┌──────────────┐  system prompt + 用户问题   ┌────────────┐
│   AI 模型    │  ────────────────────────►  │  逐 token  │
│ (只看得到这  │                              │ 生成文本   │
│  两样)       │  ◄────────────────────────   │            │
└──────────────┘         围栏 + JSON         └────────────┘
                              │
                              ▼  事后解析（模型不知道有这步）
                blocks-parser → BlockScheduler → 五类渲染器
```

模型对自己的输出会变成 `Block[]` 这件事**一无所知**。它只认为自己是在写一段 Markdown。

---

## 2. 模型"知道"的唯一渠道：动态系统提示词

模型并不知道"Loom 有一套渲染管线"。它的全部依据来自 `src/lib/chat/system-prompt.ts`：

```ts
// src/lib/chat/system-prompt.ts（节选）
const BASE_RULES = `…
【富内容块协议】
除了 Markdown，你还可以在回复里插入"围栏块"：围栏的 info string 是块类型，
围栏内是一段 JSON。解析失败的内容会退化成普通文本显示，所以宁可不写、
也不要写坏的 JSON。每个 JSON 负载都必须带 "kind" 和 "id"。

1) 图表 —— info string 写 chart
{"kind":"chart","id":"c1","chartType":"bar","title":"季度营收",
 "data":[{"季度":"Q1","营收":120}],"xKey":"季度","yKeys":["营收"]}

2) 自绘图 —— info string 写 canvas
{"kind":"canvas","id":"v1","width":640,"height":360,
 "ops":[{"op":"rect","x":40,"y":40,"w":200,"h":80,"fill":"#F1F4F8"},
        {"op":"text","x":60,"y":85,"text":"开始"}]}

3) 页面提案 —— 内容里写
{"kind":"artifact","id":"a1","blockKind":"page",
 "payload":{"blocks":[{"kind":"hero","props":{"title":"……"}}]}}
…`;

const USAGE_RULES = `
【什么时候用哪一种】
- 能用 Markdown 讲清楚的就用 Markdown，不要为了好看硬塞围栏。
- 多组数值的对比或趋势 → chart；流程、结构、示意图 → canvas；
  整页内容、落地页、官网 → artifact。
- 一次回复里围栏不超过 2 个。
`;

export function buildChatSystemPrompt(): string {
  return `${BASE_RULES}\n${describeLayoutBlocks()}\n${USAGE_RULES}`;
}
```

注意 `describeLayoutBlocks()` 是**动态注入**的——它从中央注册表读出所有 `category === "layout"` 的 `BlockSpec`，再把它们各自的 **Zod schema** 压成一行签名：

```ts
// src/lib/chat/block-catalog.ts（节选）
export function describeLayoutBlocks(): string {
  return listBlocks()
    .filter(spec => spec.category === "layout")
    .map(spec =>
      // 把 Zod schema 压成 "title: string、align?: center|left" 这种一行签名
      `- ${spec.kind}（${spec.label}）：${zodToFields(spec.schema)
 .map(fieldSketch).join("、")}`
    )
    .join("\n");
}
```

所以**模型"知道"的事情 100% 来自提示词**，包括：

- 有哪几种围栏可用（chart / canvas / artifact / component）
- 每种围栏的 JSON 形状（字段名、类型、是否可选）
- 什么时候该用哪种（决策树写在【什么时候用哪一种】里）
- 一次回复围栏不超过 2 个、不要写示例占位符等约束

至于解析器、BlockScheduler、图表 SVG 渲染、检视器表单——**模型一个字都不知道，也不必知道**。

---

## 3. 路由完全是前端的事：三道硬闸门

模型输出之后，路由由前端代码**强制执行**。三道闸门顺序生效：

### 3.1 第一道：正则扫围栏

```ts
// src/lib/chat/blocks-parser.ts
const SUPPORTED_KINDS = new Set(["chart", "canvas", "artifact", "component"]);

// 匹配 ```kind\n...\n```，kind 由 [a-zA-Z][a-zA-Z0-9_-]* 限定
const FENCE_RE = /```([a-zA-Z][a-zA-Z0-9_-]*)[^\n]*\n([\s\S]*?)```/g;
```

围栏的 **info string**（chart / canvas / artifact / component）决定下游走向。**普通代码块天然兼容**：AI 写 ` ```js ` 或 ` ```python ` 时，kind 不在 `SUPPORTED_KINDS` 里，`continue` 跳过，并入 markdown 段——所以解释代码、贴示例都不会被误伤。

### 3.2 第二道：Zod 校验 + 强制覆写 kind/id

```ts
// src/lib/chat/blocks-parser.ts
const parsed = tryParseFence(body, kind);
if (!parsed) {
  // 失败就降级为 markdown 展示原文
  blocks.push({ kind: "markdown", id: nid("blk"), source: whole });
}

// tryParseFence 内部
(json as Record<string, unknown>).kind = kind;   // ① 强制覆写 kind
if (!(json as Record<string, unknown>).id) {
  (json as Record<string, unknown>).id = nid("blk"); // ② 自动补 id
}
const result = BlockSchema.safeParse(json);      // ③ Zod discriminated union 校验
return result.success ? result.data : null;
```

这里有三个关键防御：

1. **强制覆写 `kind`**：模型可能写错（info string 是 `chart`、JSON 里却写 `"kind":"char"`）。不信任模型，以 info string 为准。
2. **自动补 `id`**：模型漏写 id 就地用 `nid("blk")` 生成。
3. **Zod safeParse**：schema 校验失败就降级为 markdown。**模型没法绕过——它只能选"kind 字段写什么"，而一旦写了 chart，所有 chart 必备字段就是 Zod 卡死的，否则根本进不了 ChartBlock 渲染器**。

Zod schema 本身就是协议的真相：

```ts
// src/lib/chat/blocks-schema.ts（节选）
export const ChartBlockSchema = z.object({
  kind: z.literal("chart"),
  id: z.string(),
  chartType: z.enum(["line", "bar", "pie", "radar"]),  // 枚举卡死
  title: z.string().optional(),
  data: z.array(z.record(z.string(), z.any())),
  xKey: z.string().optional(),
  yKeys: z.array(z.string()).optional(),
});

export const BlockSchema = z.discriminatedUnion("kind", [
  MarkdownBlockSchema, ComponentBlockSchema,
  ChartBlockSchema, CanvasBlockSchema, ArtifactBlockSchema,
]);
```

### 3.3 第三道：switch 分发 + 类型自动收窄

```tsx
// src/components/render/BlockScheduler.tsx
export function BlockScheduler({ block }: { block: Block }) {
  switch (block.kind) {
    case "markdown":  return <MarkdownBlock source={block.source} />;
    case "chart":     return <ChartBlock block={block} />;
    case "canvas":    return <CanvasBlock block={block} />;
    case "component": return <ComponentBlock block={block} />;
    case "artifact":  return <ArtifactBlock block={block} />;
    default:          return null;
  }
}
```

因为 `Block` 是 Zod 推导出的 discriminated union（`z.infer<typeof BlockSchema>`），`case "chart"` 分支里 `block` 自动收窄为 `ChartBlockT`——ChartBlock 拿到的 props 类型就是对的，**不需要 `as` 断言**。

未知的 blockKind 渲染占位卡片而非崩溃：

```tsx
// src/components/render/ComponentBlock.tsx
const spec = getBlock(block.blockKind);
if (!spec) {
  return (
    <div className="rounded-xl border border-dashed …">
      未注册的组件：
      <code>{block.blockKind}</code>
      <div className="mt-1 text-xs">
        在 <code>src/extensions/blocks/</code> 下新增同名 BlockSpec 即可启用。
      </div>
    </div>
  );
}
```

React 渲染树里**任何组件抛错都会掀翻整棵树**。LLM 输出天然不可信，所以"未知输入 → 占位 UI"是必备防御。

---

## 4. 完整例子：用户问"画一张 Q1–Q4 营收柱状图"

逐步走一遍，把上面三层串起来：

**步骤 1：模型"思考"**
生成第一个 token 前，模型读了 system prompt 里的【什么时候用哪一种】，决定这次要在文本里嵌一个 `` ```chart ... ``` ``。**注意它没有任何"渲染模式"的开关**——它只是按提示词的语义规则推断："多组数值的对比 → chart"。

**步骤 2：模型逐 token 输出**
模型并不先写 JSON 大纲，而是和 Markdown 一起**自然流式输出**：

````
好的，本季度营收如下：

```chart
{"kind":"chart","id":"c1","chartType":"bar","title":"季度营收",
"data":[{"季度":"Q1","营收":120},{"季度":"Q2","营收":158},
{"季度":"Q3","营收":140},{"季度":"Q4","营收":189}],
"xKey":"季度","yKeys":["营收"]}
```

如需进一步分析可以告诉我。
````

**步骤 3：流式期间前端持续解析**
每个 delta 到达，`useChatStream` 把 delta 拼到 `assistant.content`，触发 `MessageBubble` 重新 `parseBlocks`：

```tsx
// src/components/chat/MessageBubble.tsx
function AssistantBody({ message }: { message: ChatMessage }) {
  const blocks = useMemo(() => parseBlocks(message.content), [message.content]);
  // ...
}
```

**步骤 4：围栏闭合前的"中间态"**
围栏只吐出一半时，`FENCE_RE` 匹配不到闭合的 ```` ``` ````，于是 ```` ```chart\n{... ```` 这段暂时以 markdown 形式渲染——**用户会看到 JSON 源码逐字打出**。

**步骤 5：围栏闭合的那一帧**
`parseBlocks` 一次成功切出 `chart` 块，画面**瞬间"翻面"成柱状图**。前后的"好的，本季度营收如下："和"如需进一步分析…"各为一个 markdown 块，附在图的上方下方。

**步骤 6：消息底部出现用量标记**
```tsx
{message.usage && (
  <span className="font-mono">
    in {message.usage.inputTokens.toLocaleString()}
    · out {message.usage.outputTokens.toLocaleString()}
  </span>
)}
```

整个过程里，**模型参与了两次决策**（步骤 1 的"用 chart 不用 markdown"，步骤 2 的"chartType 填 bar、xKey 填季度"），其余全是前端框架硬约束。

---

## 5. 谁决定什么的对照表

| 决策点 | 谁决定 | 框架是否兜底 |
|---|---|---|
| **某个位置输出 ` ```chart ``` ` 还是纯文本** | 模型（受 system prompt 决策树约束） | 不兜底——错了就是错（多输出围栏是模型"画蛇添足"，不会崩溃） |
| **JSON 里字段填什么值** | 模型 | Zod 校验兜底：类型错、枚举错、缺字段 → 整段降级为 markdown |
| **JSON 里字段名 / 类型** | 框架（Zod schema 卡死） | 模型 0 权限 |
| **最终走哪个 React 组件** | 框架（`switch(block.kind)`） | 模型 0 权限 |
| **blockKind 找不到对应 BlockSpec** | — | 渲染占位卡片，不抛错 |
| **整段围栏 JSON 坏掉** | — | 静默降级为 markdown 原文展示 |

**读这张表的两个洞察**：

1. **模型只在"内容层"有自由**——输出哪类围栏、JSON 里填什么字段值；
2. **结构层全部由框架卡死**——字段名、字段类型、路由分支、坏数据处理策略。哪怕模型"判断错了"（比如想输出柱状图却填成了 pie 枚举），用户照样会看到一个饼图——不是 AI 决定要饼图，是 Zod 没拦住允许它那么写。

---

## 6. 设计哲学：模型视角朴素 vs 框架视角结构化

Loom 块协议能工作的根本前提是**"模型视角朴素、框架视角结构化"的分层**：

- 模型视角：我在写一段 Markdown，碰到数据对比的地方嵌个图表围栏。
- 框架视角：模型输出的文本里有结构化信号，按信号切块、按 schema 校验、按 kind 路由、按校验结果决定降级策略。

这种分层带来三个收益：

1. **模型实现简单**：不需要训练专用模型，也不需要微调，主流 LLM 全能用。
2. **容错天然**：坏 JSON 永远只是降级显示，不影响对话继续。
3. **协议可演进**：新增块类型 = 新 union 成员 + 新渲染器 + 新 BlockSpec，三处对齐即可，模型 prompt 由 `describeLayoutBlocks()` 自动更新。

如果反过来做（让模型"先输出 JSON 大纲再生成正文"），失去的是流式体验和"自然段落里嵌图"的感觉；如果用 function calling 切两路流，失去的是和 Markdown 混排的灵活性。当前选择在收益/成本上是**最优解**。

---

## 7. 延伸：两个常被问到的边界问题

### 7.1 为什么不用 OpenAI function calling / tool use

`function calling` 是 OpenAI 提出的"模型直接输出结构化参数"的方案，更可控。但 Loom 不用的原因：

- **供应商绑定**：每个供应商有自己的一套（OpenAI 的 tools、Anthropic 的 tool_use、Google 的 function_declarations），想跨供应商就要写适配层，违背"统一 ProviderSpec 接口"的网关设计。
- **切两路流**：function calling 把"自然语言"和"结构化参数"切成两条独立流，意味着对话里看不到"模型在思考要不要用工具"的中间过程，也没法和 Markdown 段落混排。
- **过度工程**：当前协议的失败模式（坏 JSON → 降级）天然安全，function calling 引入了"调用哪个 function、参数怎么校验"的额外复杂度，收益不够。

### 7.2 为什么不强制模型"先输出一份 JSON 大纲再生成正文"

更可控，模型先把意图列成大纲（"这里放图、那里放表格、最后一段 CTA"），再逐段渲染。代价：

- **失去流式体验**：必须等大纲生成完才能开始渲染，用户感知的延迟显著增加。
- **失去"自然段落里嵌图"的语感**：变成"先列清单再填内容"的工程化输出，对话风格僵硬。
- **两套协议要同步**：大纲格式和正文围栏格式是两套独立的约定，反而增加维护成本。

权衡之下，Loom 选了**单一协议、围栏即结构**——可观测性略差（围栏闭合前用户看到 JSON 源码），但实现简单、对话自然、流式顺畅。

---

## 8. 知识点清单

**LLM 工程**
- 结构化输出协议设计：为什么选"Markdown 围栏 + JSON"——保留在普通对话流里、可降级、供应商无关
- 动态系统提示词：能力清单由运行时注册表生成，而非写死
- LLM 输出不可信的防御性处理：Zod 校验 + 字段强制覆写 + 自动补 id + 静默降级

**TypeScript / Zod**
- `z.discriminatedUnion`：单字段判别，safeParse + 类型收窄双收益
- `z.infer<>` 从 schema 推导类型，杜绝"类型与校验两套定义"漂移
- `z.enum` 把枚举值当作 schema 一等公民，模型无法输出"非 line/bar/pie/radar"的 chartType

**JavaScript 语言细节**
- 全局正则 `RegExp.lastIndex` 的可变状态与重置（详见 `docs/06-工程与基础设施/技术难点与踩坑记录.md`）
- `JSON.parse` 的异常边界、`slice` 切片追踪游标的手写扫描器模式

**流式与网络**
- NDJSON（每行一帧 JSON）作为流式协议
- `useMemo` 依赖驱动重解析：声明式应对"每帧变一次的输入"
- 围栏闭合瞬间"翻面"的中间态视觉毛刺及为什么可接受

**React**
- discriminated union 与 `switch` 自动类型收窄
- 渲染树中任何 throw 都是全局故障 → 未知输入必须渲染占位 UI 而非崩溃

**架构模式**
- 依赖倒置：消费方只读注册表，不 import 具体实现
- "模型视角朴素、框架视角结构化"的分层——模型只需学一种文本约定，框架负责把约定变成事实
- 协议字段由框架兜底、模型只负责内容的"不可信输入"工程原则

---

*文档对应代码版本：`docs/` 建立时的 main 分支（Milestone 1–6 完成态）。*