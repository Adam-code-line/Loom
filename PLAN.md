# Loom · 实施计划

> 多 LLM 对话 + 富渲染 + 可扩展的下一代 AI Chat 平台。
> 项目位置：`D:\code\loom`

---

## 0 · 项目背景

从单一的"生成式 UI 工具"演进为"对话为入口的综合 AI Chat 平台"：

- **多 LLM**：OpenAI / Anthropic / Google Gemini / DeepSeek / 任意 OpenAI-兼容（火山、智谱、月暗、Ollama）
- **富渲染**：AI 回复按"块协议"流式路由到 5 类渲染器（Markdown / 白名单 React 组件 / recharts 图表 / Mermaid + Canvas / 工件落地页）
- **可扩展**：组件、Provider、主题、工具全部走注册表 + 用户扩展点（`src/extensions/`），不碰框架代码
- **工件精修**：完整落地页可在对话流中"提升为工件"，进入"对话 + 预览 + 检视器"工作台二次精修
- **一键部署**：CloudStudio 完成上线

---

## 1 · 核心架构

### 1.1 双层渲染策略

```
用户输入 → ChatPanel (useChat, Vercel AI SDK)
        → /api/chat (streamText, 按会话 model 路由)
        → 流式 chunk → BlockBuilder (攒成完整 block)
        → 客户端 reducer 增量更新消息
        → BlockScheduler → 各类 BlockRenderer
        → 若是 artifact 块 → 写 DB + 提供"进工作台"
        → 工作台编辑 → patch schema → iframe 增量渲染
```

### 1.2 关键技术决策

| 决策 | 目的 |
| --- | --- |
| **运行时注册 vs 编译时导入** | 用户在 `src/extensions/` 添加 .tsx 立即生效，无需改 framework |
| **BlockSpec 作为扩展锚点** | 每类块定义 `{kind, schema, render, summary}`，新块即新 kind |
| **Provider 统一接口** | `{id, kind, listModels(), streamChat(opts)}` |
| **OpenAI-兼容兜底** | `kind: 'openai-compatible'` 适配火山/智谱/月暗/Ollama 等 |
| **主题即 Token** | CSS variables + Tailwind 字典，运行时切换 |
| **检视器自动派生** | 组件 Zod schema → 检视器字段定义，免写表单 |
| **流式块协议** | 自定义 transform 把 token 流重组成"完整块" |

---

## 2 · 数据流图

```mermaid
flowchart TB
  subgraph UI
    Sched[BlockScheduler]
    Blocks[Block Renderers]
    Iframe[Artifact iframe]
  end
  subgraph Server
    ChatAPI[/api/chat/]
    ArtAPI[/api/artifacts/]
    PubAPI[/api/publish/]
  end
  subgraph AI
    Reg[Registry]
    Prov[Provider 工厂]
    LLM[(LLMs)]
  end
  subgraph Ext
    ExB[src/extensions/blocks]
    ExP[src/extensions/providers]
    ExT[src/extensions/themes]
  end
  subgraph DB[(SQLite)]
    Tables[ModelConfig / Conversation / Message / Block / Artifact / Snapshot]
  end

  UI <--> Server
  ChatAPI --> Reg --> Prov --> LLM
  Ext -.扫描加载.-> Reg
  ExB -.schema 与 render.-> Sched
  ExT -.tokens.-> Blocks
  ExP -. provider 类型.-> Prov
  UI --> Tables
```

---

## 3 · 目录结构

```
D:\code\loom\
├── PLAN.md                                ← 本文件
├── README.md
├── package.json
├── tsconfig.json
├── next.config.mjs
├── tailwind.config.ts
├── postcss.config.mjs
├── components.json                        ← shadcn 配置
├── .env.local.example                   ← 多供应商 Key 模板
├── instrumentation.ts
├── prisma/
│   ├── schema.prisma                       ← 七张表（含 Extension）
│   └── seed.ts
├── src/
│   ├── app/
│   │   ├── layout.tsx
│   │   ├── page.tsx                        ← 首页
│   │   ├── c/[conversationId]/page.tsx     ← 对话主页（核心入口）
│   │   ├── workspace/[artifactId]/page.tsx ← 工件精修工作台
│   │   ├── projects/page.tsx
│   │   ├── p/[shareId]/page.tsx            ← 公开分享只读
│   │   ├── settings/
│   │   │   ├── models/page.tsx
│   │   │   └── extensions/page.tsx
│   │   └── api/
│   │       ├── chat/route.ts               ← 多模型对话流式
│   │       ├── conversations/route.ts
│   │       ├── messages/route.ts
│   │       ├── artifacts/route.ts
│   │       ├── models/route.ts
│   │       ├── extensions/route.ts
│   │       └── publish/route.ts
│   ├── components/
│   │   ├── ui/                             ← shadcn 基础组件
│   │   ├── chat/                           ← ChatPanel / MessageList / InputBar / ModelSwitcher
│   │   ├── render/                         ← BlockScheduler + 5 类 Block
│   │   ├── blocks/                         ← 工件白名单组件
│   │   ├── workspace/                      ← WorkspaceShell / PreviewPane / Inspector
│   │   └── preview/PreviewFrame.tsx
│   ├── lib/
│   │   ├── llm/
│   │   │   ├── registry.ts
│   │   │   ├── types.ts
│   │   │   ├── stream.ts
│   │   │   └── providers/                  ← openai / anthropic / google / deepseek / openai-compatible
│   │   ├── chat/                           ← blocks-schema / prompt(动态) / parse / summary / tools
│   │   ├── schema/                         ← ui-schema + codegen
│   │   ├── extensions/                     ← loader + registry + types (✅ 已落地)
│   │   ├── db.ts                           ← Prisma client
│   │   ├── tokens.ts
│   │   └── utils.ts                        ← cn / nid
│   ├── extensions/                         ← 用户扩展根（git tracked）
│   │   ├── blocks/                         ← 用户自定义块
│   │   ├── providers/                      ← 用户自定义 LLM Provider
│   │   ├── themes/                         ← 用户自定义主题
│   │   └── tools/                          ← AI 可调用工具
│   └── themes/                             ← 内置主题（默认 + 备选）
│       ├── default/                        ← 沙土 → 赭石 → 深咖（默认）✅ 已落地
│       └── gradient/                       ← 焦糖 → 深咖 ✅ 已落地
├── templates/                              ← 内置工件模板（里程碑 5）
└── public/
```

---

## 4 · 实施里程碑

### Milestone 1 · 项目骨架 + 扩展层 ✅ 进行中

- 初始化 Next.js 15 + TS + Tailwind + shadcn + AI SDK + Prisma
- 创建 `lib/extensions/` 运行时注册表与加载器
- 创建 `src/themes/` 默认主题（木色调）
- 创建 `src/extensions/` 用户扩展点（每个目录 README + .gitkeep 占位）
- 落地首页（中文界面 + 木色调视觉验收）
- 验证 `pnpm dev`

### Milestone 2 · LLM 网关

- `lib/llm/registry.ts`：模型注册表
- `lib/llm/providers/openai-compatible.ts`：通用 OpenAI 兼容适配
- `lib/llm/providers/openai.ts`：OpenAI 直连
- `lib/llm/providers/anthropic.ts`
- `lib/llm/providers/google.ts`
- `lib/llm/providers/deepseek.ts`（走 openai-compatible）
- 用户级默认模型 + 会话级覆盖
- `/settings/models` 配置页

### Milestone 3 · 对话流式核心

- `app/api/chat/route.ts`：streamText 路由
- `app/api/conversations/route.ts`：会话 CRUD（内存起步）
- `components/chat/ChatPanel.tsx`：useChat 客户端
- `components/chat/ModelSwitcher.tsx`：切换器
- 用量统计与展示

### Milestone 4 · 块协议 + 五类渲染器

- `lib/chat/blocks-schema.ts`：Zod discriminated union
- `lib/chat/prompt.ts`：**动态提示词构建器**（自动从注册表注入可用块）
- `lib/chat/parse.ts`：流式重组
- `lib/chat/summary.ts`：上下文摘要压缩
- `components/render/BlockScheduler.tsx`：调度器
- `components/render/blocks/MarkdownBlock.tsx`
- `components/render/blocks/ComponentBlock.tsx`
- `components/render/blocks/ChartBlock.tsx`（recharts）
- `components/render/blocks/CanvasBlock.tsx`（Mermaid + 自绘）
- `components/render/blocks/ArtifactBlock.tsx`（轻量预览 + 进工作台）

### Milestone 5 · 工件精修工作台

- `lib/schema/ui-schema.ts`：工件节点树 schema
- `components/blocks/*`：白名单组件（Hero / Feature / Pricing / Form / Timeline / Footer）
- `components/blocks/registry.ts`：组件注册表
- `components/workspace/WorkspaceShell.tsx`：三栏布局
- `components/preview/PreviewFrame.tsx`：iframe srcdoc 沙箱
- `components/workspace/Inspector.tsx`：自动派生检视器表单
- `components/workspace/BlockLibrary.tsx`：模板/区块库

### Milestone 6 · 持久化 + 分享

- `prisma/schema.prisma`：七张表
  - `ModelConfig`、`Conversation`、`Message`、`Block`、`Artifact`、`Snapshot`、`Extension`
- `prisma/seed.ts`：种子模板与示例模型
- `lib/db.ts`：Prisma client
- `app/api/*` 改用 DB 持久化
- 自动保存 + 版本回滚
- `/p/[shareId]` 公开分享只读

### Milestone 7 · 部署与端到端验收

- CloudStudio 部署
- 多模型对话、五类块渲染、工件精修与分享全链路验证
- 文档补全：扩展指南、部署指南、迁移指南

---

## 5 · 关键代码契约

```ts
// 用户实现并 registerBlock(BlockSpec) 的扩展点
export type BlockSpec<P = unknown> = {
  kind: string                                  // 唯一标识 'my-chart' / 'my-poll'
  label: string                                 // UI 展示
  description: string                           // 给 LLM 看
  schema: ZodType<P>                            // payload 校验
  render: (props: { payload: P; theme: Theme }) => ReactNode
  summary?: (payload: P) => string              // 动态 prompt 描述
  example?: P                                   // few-shot
  category?: 'content' | 'data' | 'layout' | 'media' | 'custom'
}

// Provider 扩展点
export type ProviderSpec = {
  id: string
  kind: 'openai' | 'anthropic' | 'google' | 'openai-compatible'
  displayName: string
  baseUrl?: string
  listModels: () => ModelInfo[] | Promise<ModelInfo[]>
  streamChat: (opts: ChatOptions) => Promise<AsyncIterable<StreamChunk>>
}

// 主题扩展点
export type Theme = {
  id: string
  displayName: string
  tokens: Record<string, string>                // CSS 变量键值对
}
```

---

## 6 · 风险与对策

| 风险 | 对策 |
| --- | --- |
| AI 生成不合法的 JSON | streamObject + Zod 校验，解析失败保留上一版本并提示"重试" |
| 多 Provider 协议差异 | 统一 ProviderSpec 接口；OpenAI-兼容兜底 |
| 预览性能差 | iframe 仅替换 body 子树，节流 200ms |
| 上下文超长 | 摘要压缩 + 近 N 轮原文 + 系统提示词 |
| 用户扩展破坏框架 | loader 启动时 reset registries，顺序导入；每个 .tsx 仅做 module-level register |
| 导出代码样式失控 | Tailwind 类名走白名单 Token 字典 |

---

## 7 · 设计风格

| 项 | 值 |
| --- | --- |
| 主色 | 木色渐变 `#D4A373 → #A0522D → #6F4E37`（沙土 → 赭石棕 → 深咖） |
| 背景 | 暖白 `#FAF7F2` / 米白 / 浅米 |
| 文字 | 深咖 `#2A1F1A` / 中咖 / 浅咖 |
| 功能色 | 成功 `#15803D` · 警告 `#D97706` · 错误 `#B91C1C` · 链接 `#2563EB` |
| 字体 | Inter / PingFang SC / Noto Sans SC |
| 等宽 | JetBrains Mono |
| 风格关键词 | 现代极简 SaaS、对话优先、柔和暖色、可扩展 |

---

## 8 · 当前进度

- **Milestone 1**：进行中
  - 骨架配置 ✅
  - 扩展层 ✅
  - 中文界面 + 木色调 ✅
  - 用户扩展点占位 ✅
  - 待办：`pnpm install` 与 `pnpm dev` 验证