# Loom

> **把任意对话编织成任意界面。**
>
> Loom 是一个基于 Next.js 15 构建的多 LLM Chat 平台。它把 AI 回复当作
> "类型化块（Markdown / React 组件 / 图表 / Canvas / 工件）"的流来处理——
> 让用户能读、能复用、能二次精修 AI 产出的任何内容。
>
> Loom **以扩展优先**：所有块、Provider、主题都注册在运行时注册表里，
> 往 `src/extensions/` 丢一个 `.tsx`，就能点亮整个产品。

## 功能总览

- **多供应商对话**：OpenAI / Anthropic / Google Gemini / DeepSeek / 任意 OpenAI-兼容网关（Ollama / 火山 / 智谱 / 月暗…），SSE 流式输出、可中断、token 用量统计
- **块协议富渲染**：AI 回复按五类块流式调度——`markdown` / `chart`（图表）/ `canvas`（自绘 SVG）/ `component`（白名单组件）/ `artifact`（整页提案）
- **工件精修工作台**：落地页提案可"提升为工件"，进入"区块库 / 实时预览 / 检视器"三栏逐块精修
- **持久化与分享**：SQLite（Prisma）七张表；工件发布为只读快照链接 `/p/<shareId>`，重复发布不失效
- **演示模式**：一个 API Key 都没配也有离线 Provider 播放全部能力；配好 Key 后自动消失

## 快速开始

```bash
pnpm install
pnpm db:generate                     # 生成 Prisma Client（必须）
cp .env.local.example .env.local     # 可选：填任意一家供应商的 Key
pnpm dev                             # http://localhost:3000
```

> 不配任何 Key 也能跑：进入"演示模式（无需 Key）"，
> 可完整体验块协议 → 流式渲染 → 提升为工件的全链路。
> 数据库未配置 `DATABASE_URL` 时自动落到 `<项目根>/data/app.db`。

### 环境变量（`.env.local`，按需填写）

| 变量 | 作用 |
| --- | --- |
| `OPENAI_API_KEY` | OpenAI 官方 |
| `ANTHROPIC_API_KEY` | Anthropic 官方 |
| `GEMINI_API_KEY` / `GOOGLE_API_KEY` | Google Gemini（填任一即可） |
| `DEEPSEEK_API_KEY` | DeepSeek |
| `CUSTOM_OPENAI_BASE_URL` / `CUSTOM_OPENAI_API_KEY` / `CUSTOM_OPENAI_MODELS` | 任意 OpenAI-兼容网关（默认指向本机 Ollama） |
| `DATABASE_URL` | SQLite 路径；缺省时用 `data/app.db`，生产建议配绝对路径 |

## 目录结构

```
.
├── src/
│   ├── app/                        # App Router
│   │   ├── page.tsx                # 首页
│   │   ├── c/[conversationId]/     # 对话主页（c/new 新建）
│   │   ├── workspace/[id]/         # 工件精修工作台（workspace/new 新建）
│   │   ├── projects/               # 工件项目列表
│   │   ├── p/[shareId]/            # 公开分享（只读快照，SSR）
│   │   ├── settings/extensions/    # 扩展管理
│   │   └── api/                    # chat / models / conversations / artifacts / publish / extensions
│   ├── components/
│   │   ├── chat/                   # ChatPanel / MessageList / ModelSwitcher / UsageBadge…
│   │   ├── render/                 # BlockScheduler + 五类块渲染器
│   │   ├── blocks/                 # 工件白名单区块（hero / features / faq / cta…）
│   │   ├── workspace/              # WorkspaceShell / Inspector / BlockLibrary…
│   │   └── preview/                # PreviewFrame
│   ├── lib/
│   │   ├── extensions/             # 运行时注册表 + 加载器（扩展机制核心）
│   │   ├── llm/                    # Provider 接口、SSE 解析、各家适配与工厂
│   │   ├── chat/                   # 块协议 schema / 解析器 / 系统提示词 / Markdown 渲染
│   │   ├── artifacts/              # 工件模型 / 模板 / 主题 / 提升逻辑
│   │   ├── schema/                 # 检视器字段 schema（表单自动派生）
│   │   ├── theme/                  # 主题色唯一来源（蓝灰色阶 → CSS 变量 / Tailwind / 工件主题）
│   │   ├── hooks/                  # use-chat-stream / use-conversation-sync
│   │   └── db.ts / db-mappers.ts   # Prisma 单例与行映射
│   ├── extensions/                 # 用户扩展点（git tracked）
│   │   ├── blocks/                 # 自定义块（示例：pricing-card）
│   │   ├── providers/              # 自定义 LLM Provider（示例：离线演示）
│   │   ├── themes/                 # 主题扩展占位（CSS 变量级，详见目录 README）
│   │   └── tools/                  # AI 可调用工具（占位）
├── prisma/schema.prisma            # 七张表
├── docs/                           # 技术难点与踩坑记录
├── PLAN.md                         # 实施计划与进度
└── README.md
```

## 写一个扩展

往 `src/extensions/blocks/` 加一个文件，模块顶层注册即可，无需改框架任何代码：

```tsx
import { registerBlock } from "@/lib/extensions";

registerBlock({
  kind: "my-org/poll",        // 唯一标识，同名可覆盖内置块
  label: "投票组件",
  description: "给 LLM 看的用途说明",   // 会注入系统提示词
  schema: MyPollSchema,                // Zod，校验 + 派生检视器表单
  render: ({ payload, theme }) => <Poll {...payload} />,
});
```

Provider（`registerProvider`）与主题（`registerTheme`）同理，
详见各扩展目录下的 README。

## 设计风格

- **主题色唯一来源**：`src/lib/theme/tokens.ts`。色阶、应用变量表、工件变量表都在这一处；
  `tailwind.config.ts` 用 `addBase` 插件把它编译成 CSS 变量（`--primary` / `--brand` / `--loom-*` …）
  并生成 `bg-brand` / `text-brand-foreground` 等工具类，`globals.css` 与各组件里不再出现颜色字面量。
  **改主题色只改这一个文件**
- **主色**：蓝灰 `#4A6B96`（`--brand`，HSL `214 34% 44%`，色阶 600 步进），仅用于主 CTA / 聚焦环 / Logo 圆点 / 选区 / 链接 hover；装饰位置一律黑白灰，克制使用
- **中性灰阶**：背景 `#f3f5f9`（HSL `220 20% 97%`）、卡片纯白 `#ffffff`、标题 `#0f172a`、正文 `#475569`、边框 `#e2e8f0`
- **顶栏 / 浮层**：半透明浅灰 `220 18% 98.5%` + `backdrop-blur`，body 顶部 360px 白色高光，给"现代工作台"一点光线感
- **工件预览主题**：4 套可切换 —— 中性灰 / 品牌蓝灰 / 暖调 / 深色（见 `src/lib/artifacts/themes.ts`，通过 CSS 变量覆写）。
  其中"品牌蓝灰"直接引用主题色阶，"中性灰"就是 `tokens.ts` 里的 `--loom-*` 默认值；"暖调 / 深色"是内容侧的独立配色，与品牌色无关
- **图表 / 自绘图 / 画布**：刻意与主题色解耦，只用中性灰阶（数据系列靠不同灰度区分），
  灰阶同样来自 `tokens.ts` 的 `NEUTRAL_HEX`，渲染器里不写色值
- **字体**：Inter / PingFang SC / Noto Sans SC，等宽 JetBrains Mono
- **关键词**：现代极简 SaaS、对话优先、单色克制、可扩展
- **支持深色模式**：`.dark` 覆写关键变量（同一份 token 表的 dark 分支）

## 文档

- [实施计划与里程碑进度](./PLAN.md)
- [技术难点与踩坑记录](./docs/技术难点与踩坑记录.md) —— 扩展注册表生命周期、块协议容错、SSE 多供应商适配、React 流式陷阱、持久化取舍、编码事故等

## 当前进度

里程碑 **6 / 7** 已完成（骨架与扩展层 → LLM 网关 → 对话流式核心 → 块协议与渲染器 →
工件工作台 → 持久化与分享），剩部署与端到端验收——详见 `PLAN.md`。
