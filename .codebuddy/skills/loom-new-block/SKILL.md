---
name: loom-new-block
description: 在 Loom 项目（D:\code\loom）中新增一种块 kind 时的完整工作流。当用户要求"新增一个块 / 加一种块类型 / 让 AI 能输出 XX 卡片 / 新增渲染组件（如表格变体、新图表、宠物块、进度条等对话内富渲染元素）"时使用。覆盖 component 型扩展块（最小路径）与专用围栏内置块（四处对齐）两条路线，含 schema、渲染器、提示词清单、回归测试与文档的全部动作。
---

# Loom 新增块 kind 工作流

## 第零步：选路线（决定后面所有动作）

两条路线，判断标准是"AI 怎么触发它"：

| | A. component 型扩展块 | B. 专用围栏内置块 |
| --- | --- | --- |
| AI 触发方式 | ` ```component blockKind=<kind> ` 围栏包裹 | 独立围栏 ` ```<kind> ` |
| 参考实现 | `src/extensions/blocks/pricing-card.tsx` | `src/lib/chat/builtin-blocks.ts` 的 scene3d |
| 提示词侧 | **全自动**（写好 description + example 即可） | 需手动加 FENCE_DOCS 等多处 |
| 适用 | 展示型卡片（定价卡、宠物外观、信息卡） | 需要专属解析/编辑/交互的块（图表、表格、3D） |

拿不准时选 A——它是注册表原生支持的最小路径，随时可升级为 B。

## 路线 A：component 型扩展块（4 步）

1. 新建 `src/extensions/blocks/<kind>.tsx`，单文件包含：
   - Zod schema（**zod 4 语法：`z.record` 必须双参**）
   - `example`（**必须通过自己的 schema**，同时是提示词 few-shot 和区块库初始 payload）
   - `description` 写"什么时候用"，不写"它是什么"
   - `render` 内联 JSX 组件，颜色只用 `var(--loom-*)` / 主题变量（颜色字面量只许出现在 `src/lib/theme/tokens.ts`）
   - 模块顶层 `registerBlock({...})`
   - **import 只能来自 `@/lib/extensions`**（写 `@/lib/extensions/loader` 会循环依赖，表现为 `Cannot read properties of undefined (reading 'registerBlock')`）
2. `src/extensions/index.ts` 加一行 `import "./blocks/<kind>";`
3. （可选）`src/lib/chat/block-examples.ts` 的 `INTENT_RULES` 加正则触发词 → kinds
4. 验证（见下节）

## 路线 B：专用围栏内置块（"四处对齐" + 提示词侧）

漏掉任何一处都会出现特定静默故障，按此顺序：

1. **schema**：`src/lib/chat/blocks-schema.ts`——新增 `<Kind>PayloadSchema`（内容层，无 kind/id）+ `<Kind>BlockSchema`（kind literal + id），并加入 discriminated union。**`src/lib/chat/blocks-parser.ts` 的 `SUPPORTED_KINDS` 必须加 kind**——漏了围栏静默退化成源码文本，不报错。
2. **渲染器**：`src/components/render/<Kind>Block.tsx`。重依赖（如 three）用 `next/dynamic`（参考 Scene3dBlock）。
3. **注册**：`src/lib/chat/builtin-blocks.ts` 定义 BlockSpec（`schema` 用 **payload 版**）+ `registerBlock`。render 用 `createElement` 转发（SWC 会把 `<Type props>` 误判为泛型）。
4. **分发**：`src/components/render/BlockScheduler.tsx` 的 switch 加 case——**漏了渲染成空白**（default 返回 null）。
5. **提示词手动侧**（component 型不需要这步）：
   - `src/lib/chat/system-prompt.ts`：`FENCE_DOCS` 加条目；按需注入的话进 `HAND_FENCE_KINDS`
   - `src/lib/chat/block-catalog.ts`：`DEDICATED_FENCE_KINDS` 加 kind（漏了会混进组件清单）
   - `src/lib/chat/block-examples.ts`：有明确触发词就加 `INTENT_RULES`
6. **页面接入**：块要出现在 artifact 页面 / 文档插入菜单的话，加 `category: "layout"` + `serialize.ts` 的 `DOC_KINDS`；纯对话交互块用 `category: "custom"`。

## 验证（两条路线都要）

```bash
npx tsc --noEmit
npx vitest run verify/prompt-engineering.test.ts   # example 自检 + 注入用例
npx vitest run verify/packs.test.ts                # 循环依赖守卫
```

- 新写行为测试放 `verify/`，一条 `check()` = 一条 test；组件级交互测试用 jsdom（文件第一行 `// @vitest-environment jsdom`，不引 testing-library，交互用 `dispatchEvent`），参考 `verify/scene3d-blocks.test.ts` / `verify/world-session.ui.test.tsx`
- **`prompt-engineering.test.ts` 有提示词总长硬断言**（当前数值以该文件内注释与历次增量记录为准）：新块让提示词变长时，同步更新该文件的合法增量注释与阈值
- 涉及扩展加载的改动要真起一次服务：`pnpm build` → `node node_modules/next/dist/bin/next start -p 3111` → `curl -s http://127.0.0.1:3111/api/extensions` 应 200
- 代码/文档改完先不 commit，汇报给用户确认

## 完成后

在 `AGENTS.md` 块清单（8 种 kind 一节）加一行新块；路线 B 参照 `docs/Three.js三维能力方案.md` §2.3 在 `docs/` 写方案节（含"四处对齐"记录）。

## 深入细节

字段级接口、两条路线的逐文件说明、提示词三文件（catalog/examples/system-prompt）关系、测试断言细节 → 读 `references/block-reference.md`。
