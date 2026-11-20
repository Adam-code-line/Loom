# Loom 块扩展参考（字段级细节）

> 行号会漂移，本文一律用**符号名**（常量 / 函数 / 类型名）定位，全项目唯一，搜索即达。

## 1. BlockSpec 接口（`src/lib/extensions/types.ts`，搜 `BlockSpec`）

必填：

| 字段 | 说明 |
| --- | --- |
| `kind: string` | 唯一稳定标识，如 `"chart"`、`"pricing-card"` |
| `label: string` | 展示名 |
| `description: string` | **进提示词**，写"什么时候用"（模型选块的唯一依据之一） |
| `schema: ZodTypeAny` | 用 **payload 版**（不含 kind/id 协议字段），校验/编辑表单/example 三者同源 |
| `render: ({ payload }) => ReactNode` | 渲染器就带在 BlockSpec 上 |

可选：`editSchema`（比 schema 窄的编辑面）、`edit`（自定义编辑器组件）、`editValidate`、`editHint`、`summary`、`example`（few-shot + 区块库初始 payload）、`category`（`content|data|layout|media|custom`）、`internal`（宿主内部块，模型不产出，如 degraded；跳过 example 自检）。

注意：字段名是 `kind` 不是 `name`；没有单独的 renderer 注册表。`AnyBlockSpec = BlockSpec<any>`（render 参数逆变，异构 spec 进同一个 Map 必须擦除）。

注册表：`src/lib/extensions/registry.ts`——`registerBlock(spec)` 后写者胜（用户扩展可覆盖内置）；`getBlock(kind)` / `listBlocks()` 读取；`markRegisteredAsBuiltin()` 打快照区分 builtin/extension。

## 2. 注册入口链与循环依赖

- 加载顺序（`src/lib/extensions/loader.ts`）：`reset → builtins → @/extensions`，顺序决定覆盖方向。
- `src/lib/extensions/builtins.ts` 依次调 `registerBuiltinProviders` / `registerBuiltinBlocks` / `registerBuiltinTools` / `registerBuiltinLayoutBlocks`，结尾 `markRegisteredAsBuiltin()`。
- **扩展文件只能 `import { … } from "@/lib/extensions"`**（barrel 只 re-export registry/types）。import loader 会成环：loader 顶层 import `@/extensions`，扩展再 import loader 即循环，表现为运行时 `Cannot read properties of undefined (reading 'registerXxx')`。守卫：`verify/packs.test.ts`；历史故障：`docs/故障-扩展入口的循环依赖.md`。
- `src/extensions/index.ts` 是纯副作用 import 清单（无具名导出），新文件必须在这里加一行。

## 3. 渲染分发的两条通路

1. **专用围栏 kind**（chart/canvas/table/form/scene3d…）：`src/components/render/BlockScheduler.tsx` 硬编码 switch 直连渲染器组件，**不走 BlockSpec.render**。新 kind 漏加 case → 渲染 null（空白）。
2. **component 块**：`ComponentBlock.tsx` 按 `blockKind` 二次查注册表 `getBlock(block.blockKind)` → `spec.render({ payload })`，未注册渲染占位框。

渲染器位于 `src/components/render/`，barrel 在同目录 `index.ts`。

## 4. 提示词三文件关系

| 文件 | 关键符号 | 角色 |
| --- | --- | --- |
| `src/lib/chat/block-catalog.ts` | `DEDICATED_FENCE_KINDS`（**手动硬编码集合**，新专用围栏 kind 要加）、`listComponentBlockEntries()`、`FULL_DETAIL_LIMIT` | 组件清单**自动派生**自注册表；过滤专用围栏 kind；条目 ≤ 上限时全给签名，否则索引行 + 命中 detail |
| `src/lib/chat/block-examples.ts` | `INTENT_RULES`（正则→kinds，**手动加条目**）、`selectLayoutBlockKinds`、`lexicalComponentPicks`、`PAGE_INTENT`、`DEFAULT_PAGE_KINDS` | few-shot 派生（`blockExampleJson`）+ example 自检（`validateBlockExamples`）；按需注入：intent 正则命中才注入，未命中靠 BM25 词法兜底 |
| `src/lib/chat/system-prompt.ts` | `FENCE_DOCS`（**手动加条目**）、`HAND_FENCE_KINDS`、`pickFenceKinds`、`buildChatSystemPrompt` | 组装方。`pickFenceKinds`：保底强制 `table`+`chart`，命中组件强制给完整 `component` 示例，`source` 恒给 |

component 型扩展块：三个文件都不用动，清单/示例全自动（前提：description + example 写好）。
专用围栏块：`FENCE_DOCS` 必加；`DEDICATED_FENCE_KINDS` 必加；`INTENT_RULES` 视触发词加。

## 5. schema 层约定（`src/lib/chat/blocks-schema.ts`）

- payload schema 与完整 schema **共享 shape**：完整版加 `kind: z.literal(...)` + `id: z.string()`，供解析器 discriminated union 用；注册表/表单/提示词用 payload 版。文件头注释就写着"四处对齐"。
- **zod 4 语法**：`z.record` 双参必填；表单派生走 `def.type` / `z.toJSONSchema` 等公共 API，禁止 `_def.typeName` 私有内部。
- 解析失败不抛错 → 退化成源码文本（`verify/blocks-degraded.test.ts` 守着）。
- **`SUPPORTED_KINDS`（`src/lib/chat/blocks-parser.ts` 顶部常量）必须加新 kind**——漏了围栏静默退化成源码，不报错。

## 6. BlockContextProvider（`src/components/render/block-context.tsx`）

- `ask(prompt)`：填输入框当草稿；`canAsk`：当前是否允许发起（生成中 false）。
- `patch(blockId, props)`：就地改块写回原文；`canPatch`：对话/文档 true，分享页 false。
- 默认 `INERT`（全 no-op + `surface: "shared"`）；`useBlockContext()` 取不到自动回 INERT，天然降级。
- 包装位置：对话页 `ChatPanel.tsx`、文档页 `DocEditor.tsx`；分享页 `SharedDoc.tsx` **故意不包**。渲染器内交互能力（喂宠物、点击追问）应从 `useBlockContext()` 取，而不是自建通道。

## 7. 回归测试断言对照（`verify/prompt-engineering.test.ts`）

以断言内容定位（行号不引用，会漂移）：

| 找这段 | 断言 | 新块动作 |
| --- | --- | --- |
| `validateBlockExamples` 的全量检查 | 每个 example 过自己的 schema，缺 example fail | 自动覆盖，写好 example 即可 |
| `PARSE_KINDS` 或类似的 kind 数组 | 指定 kind 的 example 能被 parser 解析 | 专用围栏 kind 加进此数组 |
| 注入 CASES（text → must kinds 表） | intent 注入命中验证 | 加了 `INTENT_RULES` 就加用例 |
| `prompt.length` 硬断言 | 提示词总长上限（数值以文件内注释为准，注释里有历次增量记录） | 提示词变长时更新阈值与注释 |
| `plainPrompt.includes("pricing-card")` | 注册过的扩展块自动进组件清单 | 自动覆盖 |

其他相关：`verify/tool-blocks.test.ts`（emit_* 工具）、`verify/block-patch.test.ts`（就地编辑）、`verify/registry-hygiene.test.ts`、`verify/packs.test.ts`（循环依赖）。

测试写法：`check()` 一条即一测（`verify/_harness.ts`）；环境变量用 `withEnv()`（try/finally + undefined→delete，防 `"undefined"` 字符串污染）；组件级用 jsdom（首行 `// @vitest-environment jsdom`，不引 testing-library，交互用 `dispatchEvent`，只补 `scrollIntoView` 与 `IntersectionObserver` 两个 polyfill）；R3F 相关必须 `vi.mock("@react-three/fiber")`。

## 8. 参考实现索引

| 想参考什么 | 看哪 |
| --- | --- |
| component 型扩展块单文件写法 | `src/extensions/blocks/pricing-card.tsx` |
| 专用围栏块全链路（含 next/dynamic 重依赖） | `src/lib/chat/builtin-blocks.ts` 的 scene3d + `src/components/render/Scene3dBlock.tsx` |
| 内置块 spec 写法（createElement 转发） | `src/lib/chat/builtin-blocks.ts` 的 chartSpec |
| 工具产块（emit_*） | `src/lib/chat/builtin-tools.ts` |
| "四处对齐"方案文档范本 | `docs/Three.js三维能力方案.md` §2.3 |
| 管线系统讲解 | `docs/项目运作机制与块渲染管线.md`、`docs/AI如何决定渲染什么.md` |
