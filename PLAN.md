# Loom · 实施计划

> 多 LLM 对话 + 富渲染 + 可扩展的下一代 AI Chat 平台。
> 项目位置：`D:\code\loom`
>
> **状态**：里程碑 1–6 已完成，里程碑 7（部署与端到端验收）待办。
> 技术决策的来龙去脉见 `docs/技术难点与踩坑记录.md`。

---

## 0 · 项目背景

从单一的"生成式 UI 工具"演进为"对话为入口的综合 AI Chat 平台"：

- **多 LLM**：OpenAI / Anthropic / Google Gemini / DeepSeek / 任意 OpenAI-兼容（火山、智谱、月暗、Ollama）
- **富渲染**：AI 回复按"块协议"流式路由到 5 类渲染器（Markdown / 白名单 React 组件 / 图表 / Canvas / 工件落地页）
- **可扩展**：组件、Provider、主题、工具全部走注册表 + 用户扩展点（`src/extensions/`），不碰框架代码
- **工件精修**：完整落地页可在对话流中"提升为工件"，进入"对话 + 预览 + 检视器"工作台二次精修
- **一键部署**：CloudStudio 完成上线

---

## 1 · 核心架构

### 1.1 渲染管线（按实际实现修订）

```
用户输入 → ChatPanel（use-chat-stream：手写 NDJSON 消费，支持中断）
        → /api/chat（Registry 取 Provider → streamChat → NDJSON 逐帧转发）
        → 流式 delta → 客户端每帧重跑 parseBlocks 切块（O(n)，实测 < 1ms）
        → BlockScheduler 按 kind 分发 → 五类块渲染器
        → 若是 artifact 块 → 「提升为工件」→ 工作台
        → 工作台编辑 → 检视器改 props → 预览实时重渲染
```

> 与最初设想的差异：未使用 Vercel AI SDK 的 `useChat` / `streamText`，
> 而是"fetch + 手写 SSE 解析 + 统一 `StreamChunk`"——不与具体 SDK 耦合，
> 接入新厂商只写一个工厂调用。代价与收益见技术难点记录 §3.1。

### 1.2 关键技术决策

| 决策 | 目的 | 状态 |
| --- | --- | --- |
| **运行时注册 vs 编译时导入** | 用户在 `src/extensions/` 添加 .tsx 立即生效，无需改 framework | 已完成 |
| **BlockSpec 作为扩展锚点** | 每类块定义 `{kind, schema, render, summary}`，新块即新 kind | 已完成 |
| **Provider 统一接口** | `{id, kind, listModels(), streamChat(), isConfigured?()}` | 已完成 |
| **OpenAI-兼容兜底** | `createOpenAICompatibleProvider()` 工厂适配火山/智谱/月暗/Ollama 等 | 已完成 |
| **主题即 Token** | CSS variables + Tailwind 字典，运行时切换 | 已完成 |
| **检视器自动派生** | 组件 Zod schema → 检视器字段定义，免写表单 | 已完成 |
| **流式块协议** | 围栏 + JSON，每帧整体重解析 + 校验失败静默降级为 markdown | 已完成 |
| **content 唯一事实来源** | Block 表只是派生索引，解析规则升级后重放对齐 | 已完成 |

---

## 2 · 数据流图

```mermaid
flowchart TB
  subgraph UI
    Sched[BlockScheduler]
    Blocks[Block Renderers]
    Iframe[预览渲染]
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
  subgraph DB[(PostgreSQL)]
    Tables[ModelConfig / Conversation / Message / Block / Artifact / Snapshot / Extension]
  end

  UI <--> Server
  ChatAPI --> Reg --> Prov --> LLM
  Ext -.import 链加载.-> Reg
  ExB -.schema 与 render.-> Sched
  ExT -.tokens.-> Blocks
  ExP -. provider 类型.-> Prov
  UI --> Tables
```

---

## 3 · 目录结构（实际）

```
D:\code\loom\
├── PLAN.md / README.md / docs/              ← 文档（docs 为技术难点记录）
├── package.json / tsconfig.json / next.config.mjs
├── tailwind.config.ts / postcss.config.mjs / components.json
├── .env.local.example                       ← 多供应商 Key 模板
├── instrumentation.ts                       ← 启动钩子（注册表哨兵）
├── prisma/
│   └── schema.prisma                        ← 七张表
├── data/app.db                              ← 旧 SQLite 文件（2026-10-30 起停用，保留作备份；现在用本机 PostgreSQL）
└── src/
    ├── app/
    │   ├── layout.tsx / page.tsx            ← 首页（展示注册表统计）
    │   ├── c/new + c/[conversationId]/      ← 对话主页
    │   ├── workspace/new + workspace/[id]/  ← 工件精修工作台
    │   ├── projects/page.tsx                ← 工件项目列表
    │   ├── p/[shareId]/page.tsx             ← 公开分享（SSR 只读快照）
    │   ├── settings/extensions/page.tsx     ← 扩展管理（内置/用户来源）
    │   └── api/
    │       ├── chat/route.ts                ← NDJSON 流式对话
    │       ├── models/route.ts              ← 含 isConfigured 凭据状态
    │       ├── extensions/route.ts
    │       ├── conversations/ (+ [id]/, [id]/messages/)
    │       ├── artifacts/ (+ [id]/)
    │       └── publish/ (+ [shareId]/)
    ├── components/
    │   ├── ui/                              ← shadcn 基础组件
    │   ├── chat/                            ← ChatPanel / MessageList / MessageBubble / InputBar / ModelSwitcher / UsageBadge / EmptyState
    │   ├── render/                          ← BlockScheduler + Markdown/Chart/Canvas/Component/Artifact 五类渲染器
    │   ├── blocks/                          ← 工件白名单区块（hero/features/gallery/stats/testimonial/faq/cta/footer + registry）
    │   ├── workspace/                       ← WorkspaceShell / PreviewPane / Inspector / FieldControl / BlockLibrary / ArtifactChat / PublishControl / StatusBar
    │   ├── preview/PreviewFrame.tsx
    │   └── providers/                       ← QueryProvider（Query + devtools + IndexedDB 持久化）
    ├── lib/
    │   ├── query-client.ts                  ← QueryClient 工厂（**服务端 per-request**）+ 持久化常量
    │   ├── queries/                         ← conversation.ts（客户端 fetch）/ conversation.server.ts（服务端查库）
    │   ├── extensions/                      ← types / registry / loader / builtins / reset / metadata（扩展机制核心）
    │   ├── llm/                             ← index / sse + providers/{openai, anthropic, google, deepseek, openai-compatible}
    │   ├── chat/                            ← blocks-schema / blocks-parser / system-prompt / block-catalog / builtin-blocks / markdown / types
    │   ├── artifacts/                       ← types / store / templates / themes / normalize / promote
    │   ├── schema/inspector-fields.ts       ← 检视器字段 schema（表单自动派生）
    │   ├── theme/tokens.ts                  ← 主题色唯一来源（蓝灰色阶 / 应用变量表 / 工件变量表 / 中性灰阶）
    │   ├── hooks/                           ← use-chat-stream / use-conversation-sync
    │   ├── db.ts / db-mappers.ts / api.ts / format.ts / utils.ts
    ├── extensions/                          ← 用户扩展根（git tracked）
    │   ├── blocks/                          ← 示例：pricing-card
    │   ├── providers/                       ← 示例：离线演示 Provider（无 Key 时注册）
    │   ├── themes/  tools/                  ← themes/ 当前仅占位（实际视觉走 lib/theme/tokens.ts）
```

---

## 4 · 实施里程碑

### Milestone 1 · 项目骨架 + 扩展层（已完成）

- [x] Next.js 15 + TS + Tailwind + shadcn 风格 UI 原语
- [x] `lib/extensions/` 运行时注册表与加载器（import 顺序即优先级：reset → builtins → @/extensions）
- [x] `src/extensions/` 用户扩展点（每目录 README + 示例）
- [x] 首页中文界面 + 现代 SaaS 克制单色视觉（主题色蓝灰，统一来源为 `src/lib/theme/tokens.ts`），`pnpm dev` 验证通过

### Milestone 2 · LLM 网关（已完成）

- [x] `lib/llm/sse.ts`：通用 SSE 解析器（分帧 / [DONE] / AbortSignal / releaseLock）
- [x] `lib/llm/providers/`：openai / anthropic / google / deepseek / openai-compatible 工厂
- [x] `ProviderSpec.isConfigured()`：本地凭据判断，前端自动跳过未配置供应商
- [x] 会话级模型记录（刷新后仍成立）；`/settings/models` 独立配置页未做，
  由聊天内 ModelSwitcher + `settings/extensions` 承担（部分完成）

### Milestone 3 · 对话流式核心（已完成）

- [x] `app/api/chat/route.ts`：NDJSON 流式路由
- [x] `app/api/conversations/`（含 [id]、[id]/messages 整批 upsert 幂等同步）
- [x] `use-chat-stream.ts`：流消费、增量拼接、中断保留、用量累计
- [x] ModelSwitcher：默认供应商不可用时自动切换；UsageBadge 用量展示

### Milestone 4 · 块协议 + 五类渲染器（已完成）

- [x] `blocks-schema.ts`：Zod discriminated union，五类块
- [x] `blocks-parser.ts`：围栏解析 + 校验失败静默降级为 markdown
- [x] `system-prompt.ts` + `block-catalog.ts`：从注册表动态注入可用块
- [x] `BlockScheduler` + Markdown / Chart / Canvas / Component / Artifact 渲染器
- [x] 超长内容渲染预算（RENDER_BUDGET）
- [ ] 上下文摘要压缩（`summary.ts`），见遗留问题

### Milestone 5 · 工件精修工作台（已完成）

- [x] `lib/artifacts/`：types / store / templates / themes / normalize / promote
- [x] `lib/schema/inspector-fields.ts` + FieldControl：表单自动派生
- [x] `components/blocks/*`：白名单区块库 + registry
- [x] WorkspaceShell 三栏布局（区块库 / 预览 / 检视器）
- PreviewFrame 沙箱预览（部分完成：当前整体重建，未做"只替换 body 子树 + 节流"）

### Milestone 6 · 持久化 + 分享（已完成）

- [x] `prisma/schema.prisma`：七张表（ModelConfig / Conversation / Message / Block / Artifact / Snapshot / Extension）
- [x] `lib/db.ts`：Prisma 单例 + DATABASE_URL 绝对路径兜底
- [x] 自动保存（签名去重 + 幂等 upsert）
- [x] `/p/[shareId]` 公开分享：快照冻结 + shareId 复用（republish 语义）
- [ ] seed.ts、版本回滚 UI（Snapshot 表已具备数据基础）

### Milestone 7 · 部署与端到端验收（待办）

- [ ] CloudStudio 部署（注意：生产建议配绝对路径 `DATABASE_URL`）
- [ ] 多模型对话、五类块渲染、工件精修与分享全链路验证
- [ ] 扩展指南、部署指南、迁移指南文档补全

### 计划外完成

- **对话缓存（2026-10-30）**：消息从 RSC props 改成 TanStack Query 客户端取数 ——
  服务端预取 + `HydrationBoundary`（刷新不 loading）、切换对话命中内存缓存不发请求、
  IndexedDB 持久化（断网兜底）、保存/删除后同步失效。新依赖：
  `@tanstack/react-query` / `@tanstack/react-query-persist-client` /
  `@tanstack/query-async-storage-persister` / `idb-keyval`（**全部 5.105.0 系，必须同版本**），
  devtools 在 `devDependencies`。方案与五步实施记录见 `docs/对话缓存方案.md` §13
- **离线演示 Provider**（`src/extensions/providers/demo.ts`）：无任何 Key 时注册，
  播放覆盖五类块的预置内容流——"克隆即演示"，配好 Key 自动消失
- **分模块 git 历史**：10 批提交（骨架 → 扩展层 → 工件模型 → 块协议 → LLM 网关 →
  对话 → 工作台 → 持久化 → 演示 Provider → 文档），未推送
- **docs/ 技术难点与踩坑记录**

---

## 5 · 关键代码契约

```ts
// 用户实现并 registerBlock(BlockSpec) 的扩展点
export type BlockSpec<P = unknown> = {
  kind: string                                  // 唯一标识 'hero', 'chart.line', 'my-org/poll'
  label: string                                 // UI 展示
  description: string                           // 给 LLM 看
  schema: ZodType<P>                            // payload 校验（兼派生检视器表单）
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
  isConfigured?: () => boolean                  // 纯本地判断，不发网络请求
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

| 风险 | 对策 | 状态 |
| --- | --- | --- |
| AI 生成不合法的 JSON | Zod 校验，失败整段围栏降级为 markdown 原文 | 已落地 |
| 多 Provider 协议差异 | 统一 ProviderSpec 接口；OpenAI-兼容工厂兜底 | 已落地 |
| 预览性能差 | 当前整体 srcdoc 重建；待改"仅替换 body 子树 + 节流 200ms" | 部分完成 |
| 上下文超长 | 摘要压缩 + 近 N 轮原文 | 未实施 |
| 用户扩展破坏框架 | loader 以 import 顺序表达 reset → builtins → 用户扩展 | 已落地 |
| 导出代码样式失控 | Tailwind 类名走白名单 Token 字典 | 已落地 |
| 扩展机制静默失效 | loadExtensions 哨兵：注册表为空立刻告警 | 已落地 |

---

## 7 · 设计风格

| 项 | 值 |
| --- | --- |
| 主题色来源 | **唯一来源** `src/lib/theme/tokens.ts`：蓝灰色阶 + 应用变量表 + 工件变量表 + 中性灰阶；由 `tailwind.config.ts` 的 `addBase` 插件编译成 CSS 变量并生成 `bg-brand` 等工具类，`globals.css` 与组件里不写任何颜色字面量 |
| 主色 | 蓝灰 `#4A6B96`（`--brand` / `--primary`，HSL `214 34% 44%`，色阶 600 步进）；仅用于主 CTA / 聚焦环 / Logo 圆点 / 选区 / 链接 hover，装饰位置一律黑白灰 |
| 背景 | 浅灰白 `#f3f5f9`（HSL `220 20% 97%`），卡片纯白 `#ffffff`；body 顶部 360px 白色高光 |
| 文字 | 标题 `#0f172a`（slate-900）· 正文 `#475569`（slate-600）· 次要 `#64748b`（slate-500） |
| 中性灰阶 | 边框 `#e2e8f0` · 分隔 `#cbd5e1` · 强反差 `#334155` |
| 功能色 | 成功 `#22c55e`（HSL `142 71% 45%`）· 警告 `#f59e0b`（HSL `38 92% 50%`）· 错误 `#ef4444`（HSL `0 84% 60%`） |
| 顶栏 / 浮层 | 半透明 `220 18% 98.5%` + `backdrop-blur(10px)`（`.bar-surface` 工具类） |
| 工件预览主题 | 4 套可切换 —— 中性灰 / 品牌蓝灰 / 暖调 / 深色（`src/lib/artifacts/themes.ts`，通过 `--loom-*` CSS 变量覆写）；"品牌蓝灰"引用主题色阶，"中性灰"即 `tokens.ts` 的默认变量表 |
| 图表 / 画布 | 与主题色解耦，只用 `NEUTRAL_HEX`（slate 灰阶）；图表不依赖任何绘图库 |
| 字体 | Inter / PingFang SC / Noto Sans SC |
| 等宽 | JetBrains Mono |
| 风格关键词 | 现代极简 SaaS、对话优先、单色克制、可扩展 |

---

## 8 · 当前进度

- **Milestone 1–6 已全部完成**（含演示模式、公开分享、扩展管理页）
- **Milestone 7（待办）**：CloudStudio 部署 + 端到端验收 + 三份指南文档
- **对话缓存已完成**（2026-10-30，计划外）：消息走 TanStack Query，详见上方"计划外完成"
- **工程状态**：git 历史已按模块分 10 批提交（未推送）；
  `.env.local` 当前为空（走演示模式 + db 兜底路径）；
  无 `.gitattributes`（跨平台协作前建议补 `eol=lf`）

### 遗留问题

| # | 问题 | 位置 |
| --- | --- | --- |
| 1 | 上下文摘要压缩未实施 | `lib/chat/`（规划中的 summary） |
| 2 | 预览未做增量渲染（整体重建） | `components/preview/PreviewFrame.tsx` |
| 3 | 版本回滚无 UI（Snapshot 数据已具备） | `app/workspace/` |
| 4 | seed.ts 未写 | `prisma/` |
| 5 | 超长消息 > 8000 字符只显示"正在展开" | `lib/chat/markdown.tsx` |
| 6 | BlockSpec.render 的 `theme` 参数无消费者（已移除），`src/themes/default/` 与 `src/themes/gradient/` 的木色 / 焦糖 token 已清理；UI 实际用 `src/lib/theme/tokens.ts` 的蓝灰主题色 + `src/lib/artifacts/themes.ts` 的工件预览主题 | `src/themes/` |
