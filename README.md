# Loom

> **把任意对话编织成任意界面。**
>
> Loom 是一个 **AI 对话的富渲染、富交互平台**。
>
> 一般 Chat 应用把 AI 的回复当"一段文字"处理；Loom 把它当作**一串类型化块**
> 来流式解析、渲染，并让这些块**能看、能点、能就地改、能回问**。
> 对话不再只是问答记录，而是可以长出图表、表格、表单、自绘示意图、整页提案的界面。
>
> Loom **以扩展优先**：块、Provider、主题、工具、扩展包都注册在运行时注册表里，
> 往 `src/extensions/` 丢一个文件，就能点亮整个产品——框架一行不用改。

**长期方向**：让 Loom 成为**本地自托管的个人/团队智库**——
解决 AI 工具使用的**碎片化**：对话产生上下文，好内容定稿成**文档**沉淀，
文档反哺 AI 复用（高频知识编译成主题页、长尾知识即时检索，RAG 管长尾、Wiki 管高频）；
上下文的单位是文档，检索、共享、权限都以文档为边界。
早上聊一句"今天要做什么"，就能拿到今天需要的上下文与文档，拿到别处去用；
团队里重合的工作以共享文档的形式复用上下文，不想共享的用权限隔离。
这是目标形态，不是当前现状——已落地的部分见下方[「项目方向」](#项目方向愿景与阶段)一节的阶段表。

---

## 它解决什么

| 一般 Chat | Loom |
| --- | --- |
| 回复是一段 Markdown 文本 | 回复是**类型化块流**，逐帧解析、逐块渲染 |
| 代码块、表格只能"看" | 块**可交互**：点柱子追问、点表头排序、表单回传 |
| 模型手写 JSON，常写坏 | 由**工具产出**：模型只填结构化参数，围栏服务端生成 |
| 不满意只能重聊 | 块**可就地编辑**，改完直接回写这条消息 |
| 内容看完就散了 | 块可**收藏成工件**，可发布成只读分享链接 |
| 一条回答定稿后就没下文了 | 回答可**定稿成文档**：可继续写、可检索、可整理，成为可复用的上下文 |

## 项目方向（愿景与阶段）

最终形态：**本地自托管的上下文中枢**。一句话工作流：
> 早上打开电脑，聊聊今天要做的事，AI 从对话与文档里整理出今天需要的上下文，
> 以富渲染文档的形式交给你，拿到别的地方去用。

按"离目标还差什么"分五个阶段，**不跳步**——每一步都以已落地的能力为地基：

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| 一、富渲染对话 | 块协议、富交互、就地编辑、工具产块、扩展机制、工件 | ✅ 已完成 |
| 二、文档 = 上下文的载体 | 定稿、可写编辑、目录/标签/检索/版本/导出/分享，文档里的块同样可渲染可编辑 | ✅ 已完成（P0–P2） |
| 三、自托管底座 | 本地部署、登录与多用户隔离（邮箱魔法链接）、模型配置、临时演示部署 | 🔶 起步已落地（登录与隔离已实施） |
| 四、上下文语义 | AI 基于文档作答与追问、按文档检索注入对话上下文、接入外部上下文（本地文件/其它工具）、AI 整理归档成文档 | ✅ 已完成（P0 语义化 / P1 混合检索 / P2 注入；外部上下文源与 AI 整理归档按设计暂缓） |
| 五、团队协作 | 共享空间（文档共享复用上下文）、权限划分与隔离（不想共享的信息不可见）、多人检索 | 🔶 P0 已实施（文档级共享 ACL + 统一可见性谓词）；P1 评论/通知/presence、P2 实时同编未做 |

三条理念（新功能取舍的判断标准，详见
[`docs/智库理念与LLM-Wiki融合.md`](./docs/智库理念与LLM-Wiki融合.md)）：

- **面向人的展示优先于面向机器的组织**。chunk、向量、摘要这些 AI 的组织方式是
  可重建的派生层，不允许反向塑造人的体验；AI 整理产出的东西（主题页/索引页）
  也必须过富渲染这条线——文档不是 markdown 死稿，里面的图表/表格/3D 场景
  与对话里一样能看、能编辑、能回问，这是 Loom 区别于一般"AI 笔记"的地方。
- **上下文的联系可以加强人的联系**。人与人的协作通过上下文发生：共享一段整理好的
  文档，协作就从"从头解释"变成"从同一份上下文出发"。共享粒度永远是**文档**
  （先有"我的"边界，才谈"共享的"范围），协作动作都挂在文档上下文里，不做独立的社交层。
- **上下文的关联胜过上下文的切换**。用户要的是关联被建立、被看见，
  不是在页面之间跳来跳去。**上下文的单位是文档**，不是对话记录——
  对话负责"产生与整理"，文档负责"沉淀与复用"，搜索、共享、权限都以文档为边界来设计。

工程底线：**自托管优先**。上下文是个人与团队的敏感资产，数据留在本机（本地 PostgreSQL），
云服务只做可选的演示/转发。

## 功能总览

- **多供应商对话**：OpenAI / Anthropic / Google Gemini / DeepSeek / 任意 OpenAI-兼容网关（Ollama / 火山 / 智谱 / 月暗…），SSE 流式、可中断、token 用量统计
- **块协议富渲染**：8 类块流式调度 —— `markdown` / `chart`（图表）/ `canvas`（自绘 SVG）/ `component`（白名单组件）/ `table`（可排序、点行追问）/ `form`（输入回传）/ `artifact`（整页提案）/ `scene3d`（声明式 3D 场景，含 Minecraft 式体素结构扩展）
- **块内富交互**：悬停高亮、点击追问（`ctx.ask`）、**就地编辑并回写 `message.content`**——编辑发生在对话里，不用跳走
- **工具产出块**：`emit_chart` / `emit_table` / `emit_form`，模型只填参数；参数校验失败**回传错误让模型自愈**
- **扩展包机制**：一组扩展 + 能力声明（`network` / `storage` / `tools` / `vision`），缺能力就在加载期降级并说明原因，不会"装了但静默失效"
- **工件 = 块的仓库**：对话里点块上的「转工件」收进来，可改名、可移除块、可发布为只读快照 `/p/<shareId>`（重复发布链接不变）
- **文档 = 会话定稿出来的稿子**：一条回答存成文档，可继续写（就地编辑 / 源码模式 / 自动保存 / 冲突处理）、目录树、标签、全文检索（中文分词 + 相关性排序）、版本历史与 diff、导出 Markdown、发布只读分享——文档里的块与对话里一样可渲染、可编辑
- **上下文语义**：文档自动生成摘要/标签/类型（人工可接管），块切片 + pgvector 混合检索（词法 + 向量 RRF 融合），AI 按意图把相关文档上下文注入对话并末尾给出引用来源
- **登录与多用户**：邮箱魔法链接登录（better-auth），对话/文档/工件按用户隔离；本地开发未配发信时链接打在服务端日志里
- **对话缓存**：消息走 TanStack Query —— 切换对话命中缓存不发请求，断网时从 IndexedDB 兜底；首屏由服务端预取，刷新不 loading
- **持久化**：PostgreSQL（Prisma）15 张表（含 User/Session 登录态与 Document 系）；消息按 id 幂等同步，块单独建索引行
- **可观测性**：结构化事件日志（pino 落盘），静默降级路径全部留痕，成功率可汇总
- **演示模式**：一个 API Key 都没配也有离线 Provider 播放全部能力；配好 Key 后自动消失

## 快速开始

```bash
pnpm install
pnpm db:generate                     # 生成 Prisma Client（必须）
cp .env.local.example .env.local     # 可选：填任意一家供应商的 Key
pnpm dev                             # http://localhost:3000
```

> 不配任何 Key 也能跑：进入"演示模式（无需 Key）"，
> 可完整体验块协议 → 流式渲染 → 工具产块 → 收藏成工件的全链路。
> 数据库是**本机 PostgreSQL**（开机自启的 Windows 服务，**不随 `pnpm dev` 启停**）。
> 连不上先跑 `pnpm db:status` —— 它会直接告诉你该执行哪条命令。
> 注意 `pnpm dev` 起成功不代表库通了：Prisma 是懒连接，打开 `/projects`（会查库）才算真验证过。

### 环境变量（`.env.local`，按需填写）

| 变量 | 作用 |
| --- | --- |
| `OPENAI_API_KEY` | OpenAI 官方 |
| `ANTHROPIC_API_KEY` | Anthropic 官方 |
| `GEMINI_API_KEY` / `GOOGLE_API_KEY` | Google Gemini（填任一即可） |
| `DEEPSEEK_API_KEY` | DeepSeek |
| `CUSTOM_OPENAI_BASE_URL` / `CUSTOM_OPENAI_API_KEY` / `CUSTOM_OPENAI_MODELS` | 任意 OpenAI-兼容网关（默认指向本机 Ollama） |
| `DATABASE_URL` | PostgreSQL 连接串。**必须写在 `.env` 而不是 `.env.local`**（Prisma CLI 只读前者）；缺省兜底 `localhost:5432/loom`（不含密码） |
| `LOOM_CAPABILITIES` | 覆盖宿主能力，逗号分隔。默认 `network,storage,tools`；加 `vision` 可激活需要视觉的扩展包 |
| `LOOM_DISABLE_PACKS` | 显式禁用某个扩展包（逗号分隔的 pack id） |

## 目录结构

```
.
├── src/
│   ├── app/                        # App Router
│   │   ├── page.tsx                # 首页
│   │   ├── c/[conversationId]/     # 对话主页（c/new 新建）
│   │   ├── docs/[id]/              # 文档 = 会话定稿出来的稿子（阅读/编辑 + 目录 + 标签 + 检索）
│   │   ├── workspace/[id]/         # 工件 = 块的仓库 / 收藏夹
│   │   ├── projects/               # 对话列表 + 文档区 + 工件列表
│   │   ├── p/[shareId]/            # 公开分享（只读快照，SSR）
│   │   ├── login/                  # 邮箱魔法链接登录
│   │   ├── settings/extensions/    # 扩展管理
│   │   └── api/                    # chat / models / conversations / documents / folders / artifacts / publish / extensions / auth
│   ├── components/
│   │   ├── chat/                   # ChatPanel / MessageList / ChatBlock（就地编辑）/ ModelSwitcher…
│   │   ├── render/                 # BlockScheduler + 各类块渲染器
│   │   ├── blocks/                 # 工件白名单区块（hero / features / faq / cta / stats…）
│   │   ├── workspace/              # WorkspaceShell（块仓库）/ PublishControl / FieldControl
│   │   ├── docs/                   # DocEditor / DocHistory / DocShare / FolderTree / DocList…
│   │   └── providers/              # QueryProvider（Query + devtools + IndexedDB 持久化）
│   ├── content/
│   │   └── landing.ts              # 首页全部文案（改首页文字只改这里）
│   ├── lib/
│   │   ├── query-client.ts         # QueryClient 工厂（**服务端每次请求新建**）+ 持久化常量
│   │   ├── queries/                # conversation.ts（客户端 fetch）/ .server.ts（服务端查库）
│   │   ├── extensions/             # 运行时注册表 + 加载器（扩展机制核心）
│   │   ├── llm/                    # Provider 接口、SSE 解析、各家适配与工厂
│   │   ├── chat/                   # 块协议 schema / 增量解析器 / 系统提示词 / 目录注入 / 内置工具
│   │   ├── documents/              # 定稿拼装 / 写序列化 / 目录树 / 检索 / 版本 / diff
│   │   ├── observability.ts        # 结构化事件日志门面（+ node/pino 输出层）
│   │   ├── artifacts/              # 工件模型 / store / 主题 / 提升逻辑
│   │   ├── schema/                 # 表单字段派生（Zod → 字段定义）
│   │   ├── theme/                  # 主题色唯一来源（见下方"设计风格"）
│   │   ├── hooks/                  # use-chat-stream / use-conversation-sync
│   │   └── db.ts / db-mappers.ts   # Prisma 单例与行映射
│   ├── extensions/                 # 用户扩展点（git tracked）
│   │   ├── blocks/                 # 自定义块（示例：pricing-card）
│   │   ├── providers/              # 自定义 LLM Provider（示例：离线演示）
│   │   ├── themes/                 # 主题扩展占位
│   │   ├── tools/                  # AI 可调用工具
│   │   └── packs/                  # 扩展包（示例：需要 vision 的包，默认降级）
│   └── instrumentation.ts          # 启动时预加载扩展注册表
├── prisma/schema.prisma            # 15 张表（User/Session 登录态 + Document 系 + 业务表）
├── verify/                         # 回归测试（Vitest：pnpm verify）
├── docs/                           # 技术文档、任务说明、故障记录
└── README.md / AGENTS.md           # 项目说明 / AI 速查
```

## 写一个扩展

往 `src/extensions/blocks/` 加一个文件，模块顶层注册即可，无需改框架任何代码：

```tsx
import { registerBlock } from "@/lib/extensions";

registerBlock({
  kind: "my-org/poll",        // 唯一标识，同名可覆盖内置块
  label: "投票组件",
  description: "给 LLM 看的用途说明",   // 会注入系统提示词
  category: "content",        // layout 才会进工件区块清单
  schema: MyPollSchema,       // Zod，校验 + 派生编辑表单
  example: { question: "…", options: […] },   // 会被提示词当作 few-shot 用
  render: ({ payload, ctx }) => <Poll {...payload} />,
});
```

然后到 `src/extensions/index.ts` 加一行 `import "./blocks/my-poll";`。

Provider（`registerProvider`）、主题（`registerTheme`）、工具（`registerTool`）、
扩展包（`registerPack`）同理，详见各扩展目录下的 README。

> ⚠️ 扩展文件**只能**从 `@/lib/extensions` 导入。从 `@/lib/extensions/loader` 导入会形成
> 循环依赖（loader 顶层 import 了扩展入口），表现为 `Cannot read properties of undefined (reading 'registerXxx')`。
> 详见 [`docs/故障-扩展入口的循环依赖.md`](./docs/故障-扩展入口的循环依赖.md)。

## 设计风格

- **主题色唯一来源**：`src/lib/theme/tokens.ts`。色阶、应用变量表、工件变量表都在这一处；
  `tailwind.config.ts` 用 `addBase` 插件把它编译成 CSS 变量（`--primary` / `--brand` / `--loom-*` …）
  并生成 `bg-brand` / `text-brand-foreground` 等工具类，**`globals.css` 与组件里不出现颜色字面量**。
  **改主题色只改这一个文件**
- **主色：宇宙蓝**。两个语义**刻意不同值**：
  - `--primary` = `#2C61DD`（`222 72% 52%`，色阶 600）—— 按钮底 / 聚焦环，**白字对比度 5.44:1（过 AA）**
  - `--brand` = `#3E69EA`（`225 80% 58%`）—— Logo / 渐变 / 光晕 / 星点，这些位置不承载正文，可以取更亮的一档
  - 分工依据：`--primary` 回答"主操作是什么"，`--brand` 回答"Loom 是谁"。合成一个值只能二选一：取亮则按钮字发虚，取稳则整体发灰
- **中性灰阶**：背景 `#F8F9FC`（HSL `222 40% 98%`，近白带一层冷蓝）、卡片纯白 `#ffffff`、标题 `#0f172a`、正文 `#475569`、边框 `#e2e8f0`
- **顶栏 / 浮层**：半透明浅灰 `220 18% 98.5%` + `backdrop-blur`，body 顶部 360px 白色高光
- **首页背景层**：`cosmic-field` / `cosmic-drift` 两个 utility（`globals.css`）——星云光晕 + 星点 + 细网格，
  纯 CSS 渐变合成，不引图片、不用 canvas；30s 极慢漂浮，系统开启"减少动效"时自动关闭。
  颜色只引用 `--brand`，换主题色时背景自动跟随
- **工件主题**：4 套 —— 中性灰 / 品牌蓝灰 / 暖调 / 深色（见 `src/lib/artifacts/themes.ts`）。
  主题不是"换一套组件"，而是**换一组 `--loom-*` CSS 变量**，所以新增区块自动跟随
- **图表 / 自绘图 / 画布**：刻意与主题色解耦，只用中性灰阶（数据系列靠不同灰度区分），
  灰阶同样来自 `tokens.ts` 的 `NEUTRAL_HEX`
- **字体**：Inter / PingFang SC / Noto Sans SC，等宽 JetBrains Mono
- **支持深色模式**：`.dark` 覆写应用变量；`--loom-*` **不**随深色模式变（工件长什么样由工件主题决定）

## 文档

| 文档 | 内容 |
| --- | --- |
| [`AGENTS.md`](./AGENTS.md) | **给 AI 的项目速查**：简介、技术栈、命令、目录约定、硬规矩、常见坑 |
| [`docs/项目运作机制与块渲染管线.md`](./docs/项目运作机制与块渲染管线.md) | 从输入到渲染的完整链路 |
| [`docs/项目依赖图.md`](./docs/项目依赖图.md) | 模块依赖关系 |
| [`docs/富交互与块能力扩展路线.md`](./docs/富交互与块能力扩展路线.md) | 五个核心任务的路线与进度 |
| [`docs/任务3-块由工具产出.md`](./docs/任务3-块由工具产出.md) | 工具产块：为什么、怎么做、怎么接真实数据源 |
| [`docs/任务5-成功率与扩展包.md`](./docs/任务5-成功率与扩展包.md) | 成功率工程 + 扩展包机制 |
| [`docs/故障-扩展入口的循环依赖.md`](./docs/故障-扩展入口的循环依赖.md) | 一次真实的启动崩溃与修复 |
| [`docs/技术难点与踩坑记录.md`](./docs/技术难点与踩坑记录.md) | 注册表生命周期、SSE 适配、流式陷阱、持久化取舍 |
| [`docs/未来可能的扩展（暂不做）.md`](./docs/未来可能的扩展（暂不做）.md) | 四项刻意不做的增量 + 触发条件 |
| [`docs/文档系统方案.md`](./docs/文档系统方案.md) / [`docs/文档系统P2方案.md`](./docs/文档系统P2方案.md) | 文档系统：定稿 / 写路径 / 目录·检索·版本·分享（均已实施） |
| [`docs/按需注入-提示词与工具.md`](./docs/按需注入-提示词与工具.md) | 提示词与工具的按需注入：三道闸门 |
| [`docs/可观测性方案.md`](./docs/可观测性方案.md) | 结构化事件日志：分层、事件清单、环境变量 |
| [`docs/上线前准备方案.md`](./docs/上线前准备方案.md) | 多用户隔离、chat 防护、环境管理、运维与合规 |
| [`docs/自托管与SaaS部署方案.md`](./docs/自托管与SaaS部署方案.md) | 部署形态：自托管实现与 Docker 化、SaaS 主路（我部署运营、用户即开即用） |
| [`docs/上下文系统设计.md`](./docs/上下文系统设计.md) | 阶段四方案：文档语义化（摘要/标签/类型）、混合检索（词法+向量）、上下文注入对话（已实施，记录见 [`docs/上下文系统实现记录.md`](./docs/上下文系统实现记录.md)） |
| [`docs/团队协作方案.md`](./docs/团队协作方案.md) | 阶段五方案：文档级共享 ACL、统一可见性谓词（P0 已实施——六条读路径过闸、「协作」面板、「与我共享」）、评论/通知/presence、实时同编的触发条件（P1/P2 未实施） |
| [`docs/定位与差异化.md`](./docs/定位与差异化.md) | 方向文档：与 Outline / 飞书的定位差异与创新点（AI 是第一作者、文档反哺 AI、权限对 AI 生效） |
| [`docs/智库理念与LLM-Wiki融合.md`](./docs/智库理念与LLM-Wiki融合.md) | 方向文档：三条产品理念（已进上方原则区）+ Karpathy LLM Wiki（前置编译/长效沉淀/动态迭代/零检索查询）与现有 RAG 的互补架构、开源方案盘点、落地路径与已拍板决策 |
| [`docs/块编辑方案.md`](./docs/块编辑方案.md) | 块编辑改进方案：可编辑面（editSchema）收窄到用户意图、保存前校验兜底、编辑面板锚定浮层与弹出动画、canvas 图元点选高亮与正交字段列表（P0–P2 已实施） |
| [`docs/块个性化定制方案.md`](./docs/块个性化定制方案.md) | 块个性化定制：就地定制 → 全局偏好（渲染合并 + 生成注入）→ AI 遵守；承接工件线原始意图（方案，与用户个性化系统合并实施） |
| [`docs/对话缓存方案.md`](./docs/对话缓存方案.md) | 对话/消息缓存：为什么做、四层设计、五步实施记录（§13）。**动消息加载前先看它** |
| [`docs/相关论文选编.md`](./docs/相关论文选编.md) | 与项目方向契合的论文清单（2024–2026 跨领域为主）：上下文工程、代理式 RAG、生成式与可塑界面、人机协作知识治理，每篇注明对应 Loom 哪个模块 |

> 完整文档索引（含三维块、流式渲染、测试体系、踩坑记录等）见 [`AGENTS.md`](./AGENTS.md) 第 10 节。

## 当前进度

- **路线文档的五个核心任务全部完成**：块可交互 + 回流、就地编辑回写、工具产出块、
  表格/表单块、成功率工程 + 扩展包机制。工件工作台已按计划降级成"块的仓库 / 收藏夹"。
- **文档系统（P0 定稿 / P1 可写 / P2 整理检索版本交付）已全部实施**：目录、标签、
  置顶、全文检索、版本与 diff、导出、分享快照都在线。
- **自托管底座已起步**：邮箱魔法链接登录（better-auth）+ 多用户数据隔离 + 临时演示部署
  （`pnpm demo` 一键隧道出公网链接）。
- **三维能力**：`scene3d` 声明式场景块已实施，含 Minecraft 式体素结构扩展（P1+P2）。
- **可观测性**：结构化事件日志（pino）已上线，静默降级路径全部留痕。
- **对话缓存（2026-10-30 完成）**：消息改走 TanStack Query——切换对话命中内存缓存不发请求，
  首屏由服务端预取（刷新不 loading），断网时从 IndexedDB 兜底。
- **上下文系统（2026-11-15 完成）**：P0 语义元数据（摘要/标签/类型，写入点触发 + 哈希去重）、
  P1 混合检索（pgvector HNSW 主路 + 进程内余弦降级）、P2 上下文注入（意图判定 → RRF 融合 →
  预算裁剪 → 来源引用）；实施记录见 [`docs/上下文系统实现记录.md`](./docs/上下文系统实现记录.md)。

**接下来往哪走**：见上文[「项目方向」](#项目方向愿景与阶段)的阶段表——
阶段五（团队协作）P0 权限模型与统一可见性过滤已实施，
下一步是 P1：块级评论、@ 提及、活动流通知；实时同编（P2）最后。
LLM Wiki 式的知识编译层（AI 整理归档 / 主题页 / 文档体检——RAG 管长尾、Wiki 管高频），
方向与落地路径见 [`docs/智库理念与LLM-Wiki融合.md`](./docs/智库理念与LLM-Wiki融合.md) §七。

刻意不做、等条件成熟再取的增量见
[`docs/未来可能的扩展（暂不做）.md`](./docs/未来可能的扩展（暂不做）.md)。
