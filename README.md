# Loom

> **本地自托管、Agent 驱动的个人/团队智库。**
>
> 对话是上下文的**出生地**，不是终点：聊出来的结论定稿成文档、编译成主题页；
> Agent 在后台整理收件箱、体检文档、编译主题、生成每日简报——产出以**提案**交付，
> 人签收之后才入库。
>
> 富渲染块与块内富交互仍是产品的地基：整理出来的知识不是 markdown 死稿，
> 而是图表能点、表格能问、结论能就地改、场景能走进的**活页面**。

**长期方向**：解决 AI 工具使用的**碎片化**——对话产生上下文，文档沉淀上下文，
Agent 维护上下文，AI 复用上下文（RAG 管长尾、Wiki 管高频）；
上下文的单位是文档，检索、共享、权限都以文档为边界。
早上打开电脑，Agent 从对话与文档里整理出今天需要的上下文交给你，拿到别处去用；
团队里重合的工作以共享文档复用上下文，不想共享的用权限隔离。

这是目标形态与当前实现的组合：已落地的部分见下方[「项目方向」](#项目方向愿景与阶段)阶段表，
Agent 编排（阶段六）已实施（A0–A4，2026-12-03）。

---

## 它解决什么

| 一般 Chat | Loom |
| --- | --- |
| 回复是一段 Markdown 文本 | 回复是**类型化块流**，逐帧解析、逐块渲染 |
| 代码块、表格只能"看" | 块**可交互**：点柱子追问、点表头排序、表单回传 |
| 模型手写 JSON，常写坏 | 由**工具产出**：模型只填结构化参数，围栏服务端生成 |
| 不满意只能重聊 | 块**可就地编辑**，改完直接回写这条消息 |
| 内容看完就散了 | 回答可**定稿成文档**：可继续写、可检索、可整理 |
| 每次提问都从零检索推理 | **三级注入**：先查主题页/索引页（编译知识），不够再查原始片段 |
| 知识越积越乱、收件箱永不空 | Agent **整理收件箱 / 体检文档 / 编译主题页**（阶段六，已上线） |
| 早上不知道从哪开始 | **每日简报**任务：今天值得关注什么、哪些问题悬而未决（阶段六，已上线） |

## 项目方向（愿景与阶段）

最终形态：**本地自托管的上下文中枢 + 会干活的知识 Agent**。一句话工作流：
> 早上打开电脑，Agent 已经整理好今天需要的上下文——来自最近对话与文档，
> 以富渲染文档的形式交给你审阅；你签收哪些，哪些就成为库的一部分。

按"离目标还差什么"分六个阶段，**不跳步**——每一步都以已落地的能力为地基：

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| 一、富渲染对话 | 块协议、富交互、就地编辑、工具产块、扩展机制 | ✅ 已完成 |
| 二、文档 = 上下文的载体 | 定稿、可写编辑、目录/标签/检索/版本/导出/分享，文档里的块同样可渲染可编辑 | ✅ 已完成（P0–P2） |
| 三、自托管底座 | 本地部署、登录与多用户隔离（邮箱魔法链接）、模型配置、临时演示部署 | 🔶 登录/隔离/演示部署已实施；整站 Docker 化未做 |
| 四、上下文语义 | 文档语义化、混合检索、检索注入对话、AI 整理归档成文档 | ✅ 已完成（P0–P2 + 智库能力 P0–P3；外部上下文源 P0 网页剪藏已实施） |
| 五、团队协作 | 共享空间、权限划分与隔离、评论与活动流 | 🔶 P0 共享 ACL + P1 评论/活动流已实施；presence、实时同编未做 |
| 六、Agent 编排 | 指令下发、收件箱整理、文档体检、主题页编译、每日简报、提案签收 | 🔶 A0–A4 已实施（2026-12-03）；检索信号选题等后置项见方案 §八 |

三条理念（新功能取舍的判断标准，详见
[`docs/00-总览与理念/智库理念与LLM-Wiki融合.md`](./docs/00-总览与理念/智库理念与LLM-Wiki融合.md)）：

- **面向人的展示优先于面向机器的组织**。chunk、向量、摘要这些 AI 的组织方式是
  可重建的派生层，不允许反向塑造人的体验；AI 整理产出的东西（主题页/索引页/体检报告）
  也必须过富渲染这条线——人愿意打开的页面才算数。
- **上下文的联系可以加强人的联系**。人与人的协作通过上下文发生：共享一段整理好的
  文档，协作就从"从头解释"变成"从同一份上下文出发"。共享粒度永远是**文档**
  （先有"我的"边界，才谈"共享的"范围），协作动作都挂在文档上下文里，不做独立的社交层。
- **上下文的关联胜过上下文的切换**。用户要的是关联被建立、被看见，
  不是在页面之间跳来跳去。**上下文的单位是文档**，不是对话记录——
  对话负责"产生与整理"，文档负责"沉淀与复用"，搜索、共享、权限都以文档为边界来设计。

工程底线：**自托管优先**。上下文是个人与团队的敏感资产，数据留在本机（本地 PostgreSQL），
云服务只做可选的演示/转发。

## 功能总览

**对话与富渲染**

- **多供应商对话**：OpenAI / Anthropic / Google Gemini / DeepSeek / 任意 OpenAI-兼容网关（Ollama / 火山 / 智谱 / 月暗…），SSE 流式、可中断、token 用量统计
- **块协议富渲染**：10 类块流式调度 —— `markdown` / `chart` / `canvas` / `table`（可排序、点行追问）/ `form`（输入回传）/ `component`（白名单组件）/ `scene3d`（声明式 3D，含 Minecraft 式体素）/ `source`（引用来源，区分编译知识与原始片段）/ `whiteboard`（自由绘图）/ `degraded`（解析失败降级卡）
- **块内富交互**：悬停高亮、点击追问（`ctx.ask`）、**就地编辑并回写 `message.content`**——编辑发生在对话里，不用跳走
- **工具产出块**：`emit_chart` / `emit_table` / `emit_form`，模型只填参数；参数校验失败**回传错误让模型自愈**
- **扩展包机制**：一组扩展 + 能力声明（`network` / `storage` / `tools` / `vision`），缺能力就在加载期降级并说明原因，不会"装了但静默失效"

**文档与知识沉淀**

- **文档 = 会话定稿出来的稿子**：可继续写（就地编辑 / 源码模式 / 自动保存 / 乐观锁冲突处理）、目录树、标签、全文检索（中文分词 + 相关性排序）、版本历史与 diff、导出 Markdown、发布只读分享——文档里的块与对话里一样可渲染、可编辑

**智库与上下文**

- **主题页 / 索引页**：`docKind` 正式身份，可由对话一句话整理（`wiki_upsert`，产物先进收件箱草稿，人审转正）；人工改动即冻结自动覆盖
- **三级注入**：主题页/索引页 → 原始片段，编译知识优先、原始片段兜底；`source` 块标注层级（「主题页」徽标）
- **双链与图谱**：`[[双链]]`（围栏/行内代码感知）+ 反链区 + `/docs/graph` 知识图谱（引用/标签/相似三种真实派生边，2D/3D 切换）
- **批量导入**：拖拽 Markdown 文件夹入库（front-matter 轻解析、标题去重、进度真实、完成后直达图谱）
- **网页剪藏**：一个 URL 抓正文进收件箱草稿（readability 提取、表格/代码结构保留、出处署名与原文链接、同 URL 幂等、内网地址拒绝）——签收后才进主列表与 AI 上下文
- **感知细节**：整理卡（真实落库统计 + 鲁姆联动）、注入横幅（"本次参考了你库里的 N 篇"）、空库模板卡

**协作与多用户**

- **共享与权限**：文档级共享 ACL（user / team），统一可见性谓词管住全部读路径——"无权 = 不存在"
- **评论与活动流**：块级旁注评论（锚点三元组 + blockHint，编辑漂移时优雅降级）、@ 提及、活动流给相关人"发生了什么"
- **登录**：邮箱魔法链接（better-auth），对话/文档按用户隔离；本地开发未配发信时链接打在服务端日志

**Agent 编排（阶段六，A0–A4 已实施）**

- **任务台 `/tasks`**：待签收提案 / 运行中任务 / 建议条（收件箱该整理了、体检到期）
- **四类任务**：收件箱整理、文档体检（孤儿/过时/矛盾/缺链 → 体检报告 + 修复提案）、主题页编译（多步、每条结论带来源）、每日简报（今日上下文）
- **提案签收**：new_doc / edit_doc / tag / link / move，diff 审阅后接受或拒绝；**Agent 永不直接改定稿文档**

**工程底座**

- **对话缓存**：消息走 TanStack Query —— 切换对话命中缓存不发请求，断网时从 IndexedDB 兜底；首屏由服务端预取，刷新不 loading
- **持久化**：PostgreSQL 18 + pgvector（Docker 容器 `loom-db`，26 张表）；消息按 id 幂等同步，块单独建索引行
- **可观测性**：pino 结构化事件落盘，静默降级路径全部留痕（围栏降级 / 注入没命中 / 工具失败 / 整理体检）
- **回归**：Vitest **1265 条**断言（60 个文件，`pnpm verify`），含组件级 jsdom 回归
- **演示模式**：一个 API Key 都没配也有离线 Provider 播放全部能力；配好 Key 后自动消失

## 快速开始

```bash
pnpm install                          # 安装（postinstall 会 prisma generate）
pnpm db:generate                      # 显式生成 Prisma Client（首次克隆建议跑）
docker compose up -d                  # 启动 PostgreSQL + pgvector（容器 loom-db，端口 5433）
cp .env.local.example .env            # 必填 DATABASE_URL（必须放 .env，Prisma CLI 只读它）
pnpm db:migrate                       # 首次：按 prisma/migrations 建表
pnpm dev                              # http://localhost:3000
```

> 不配任何 Key 也能跑：进入"演示模式（无需 Key）"，
> 可完整体验块协议 → 流式渲染 → 工具产块 → 定稿/整理 → 知识图谱的全链路。
> 数据库是 **Docker 容器**（`restart: unless-stopped`，开机自启，**不随 `pnpm dev` 启停**）。
> 连不上先跑 `pnpm db:status`；想确认语义检索链路（embedding 端点/模型/维度）跑 `pnpm ctx:check`。
> 注意 `pnpm dev` 起成功不代表库通了：Prisma 是懒连接，打开 `/docs`（会查库）才算真验证过。
> 保姆级协作教程（克隆 / 分支 / Docker / 服务清单 / 提交规范 / 排错）见
> [`docs/00-总览与理念/协作开发入门指南.md`](./docs/00-总览与理念/协作开发入门指南.md)。

### 环境变量

`.env`（**必需**）：

| 变量 | 作用 |
| --- | --- |
| `DATABASE_URL` | PostgreSQL 连接串。**必须写在 `.env` 而不是 `.env.local`**（Prisma CLI 只读前者）；本地默认指向 `localhost:5433`（Docker 容器） |

`.env.local`（可选，按需填写）：

| 变量 | 作用 |
| --- | --- |
| `OPENAI_API_KEY` | OpenAI 官方 |
| `ANTHROPIC_API_KEY` | Anthropic 官方 |
| `GEMINI_API_KEY` / `GOOGLE_API_KEY` | Google Gemini（填任一即可） |
| `DEEPSEEK_API_KEY` | DeepSeek |
| `CUSTOM_OPENAI_BASE_URL` / `CUSTOM_OPENAI_API_KEY` / `CUSTOM_OPENAI_MODELS` | 任意 OpenAI-兼容网关（默认指向本机 Ollama） |
| `CUSTOM_OPENAI_SUPPORTS_TOOLS` | 自定义网关是否认 `tools` 字段（默认关；确认支持再开） |
| `CUSTOM_OPENAI_EMBEDDING_URL` / `CUSTOM_OPENAI_EMBEDDING_MODEL` / `CUSTOM_OPENAI_EMBEDDING_DIM` | 自托管 embedding（Ollama `/v1/embeddings`）；**DIM 部署期定死**，换模型 = 全量重算 |
| `LOOM_CAPABILITIES` | 覆盖宿主能力，逗号分隔。默认 `network,storage,tools`；加 `vision` 可激活需要视觉的扩展包 |
| `LOOM_DISABLE_PACKS` | 显式禁用某个扩展包（逗号分隔的 pack id） |
| `LOOM_LOG_LEVEL` | 服务端日志级别（如 `warn` 只看异常） |

## 目录结构

```
.
├── src/
│   ├── app/                        # App Router
│   │   ├── page.tsx                # 首页（交互织机 LoomHero + 知识织锦）
│   │   ├── c/[conversationId]/     # 对话主页（c/new 新建）——上下文的出生地
│   │   ├── docs/                   # 文档区：列表/阅读/编辑 + 图谱（docs/graph）+ 演示种子
│   │   ├── tasks/                  # 任务台（阶段六）：提案签收 / 任务进度 / 建议条
│   │   ├── p/[shareId]/            # 公开分享（只读快照，SSR）
│   │   ├── login/                  # 邮箱魔法链接登录
│   │   ├── settings/               # 设置总页（账号/外观/块偏好/扩展）
│   │   └── api/                    # chat / models / conversations / documents / folders / shares
│   │                               # / extensions / auth / activities / prefs / agent / wiki
│   ├── components/
│   │   ├── layout/                 # 织机壳：AppShell / Rail（左轨导航）/ CommandPalette（⌘K）
│   │   ├── brand/                  # 织机视觉件：LogoMark / ShuttleMark / ThreadDivider
│   │   ├── ui/                     # 交互原语包装（Radix + cmdk + sonner），样式只吃 tokens
│   │   ├── landing/                # LoomHero（交互织机）/ KnowledgeWeave（知识织锦）
│   │   ├── chat/                   # ChatPanel / MessageList / ChatBlock / 整理卡 / 注入横幅
│   │   ├── render/                 # BlockScheduler + 各类块渲染器 + 块编辑面板
│   │   ├── blocks/                 # 历史工件快照白名单区块（仅分享页兼容渲染）
│   │   ├── workspace/              # FieldControl（块编辑表单控件，历史目录名保留）
│   │   ├── docs/                   # DocEditor / DocHistory / DocShare / FolderTree / 评论旁注 / 反链
│   │   ├── wiki/                   # WikiStarter / WikiImport / 知识图谱
│   │   ├── tasks/                  # 任务台组件（阶段六）
│   │   ├── mascot/                 # 鲁姆（右下角电子宠物）
│   │   ├── settings/               # 设置面板（外观 / 块偏好 / 鲁姆）
│   │   └── providers/              # QueryProvider（Query + devtools + IndexedDB 持久化）
│   ├── content/
│   │   └── landing.ts              # 首页全部文案（改首页文字只改这里）
│   ├── lib/
│   │   ├── query-client.ts         # QueryClient 工厂（**服务端每次请求新建**）+ 持久化常量
│   │   ├── queries/                # conversation.ts（客户端 fetch）/ .server.ts（服务端查库）
│   │   ├── extensions/             # 运行时注册表 + 加载器（扩展机制核心）
│   │   ├── llm/                    # Provider 接口、SSE 解析、各家适配与工厂
│   │   ├── chat/                   # 块协议 schema / 增量解析器 / 系统提示词 / 工具循环 / 注入闸门
│   │   ├── documents/              # 定稿拼装 / 写序列化 / 目录树 / 检索 / 版本 / diff / 可见性谓词
│   │   ├── context/                # 语义生成（摘要/标签/类型）与向量检索
│   │   ├── wiki/                   # 整理归档 / 体检 / 双链 / 图谱派生 / 种子与导入 / 网页剪藏
│   │   ├── agent/                  # Agent 任务 / worker / 提案与签收（阶段六）
│   │   ├── observability*.ts       # 结构化事件日志门面（+ node/pino 输出层）
│   │   ├── artifacts/serialize.ts  # 仅退役迁移用（旧工件快照 → 文档围栏）
│   │   ├── schema/                 # 表单字段派生（Zod → 字段定义）
│   │   ├── theme/                  # 主题色唯一来源（见下方"设计风格"）
│   │   ├── mascot/                 # 鲁姆状态机 / 素材映射 / store
│   │   ├── hooks/                  # use-chat-stream / use-conversation-sync
│   │   └── db.ts / db-mappers.ts   # Prisma 单例与行映射
│   ├── extensions/                 # 用户扩展点（git tracked）
│   │   ├── blocks/ providers/ themes/ tools/ packs/   # 内置示例与扩展位
│   └── instrumentation.ts          # 启动时预加载扩展注册表
├── prisma/schema.prisma            # 26 张表（登录态 + 文档系 + 协作 + 智库派生 + Agent 任务/提案）
├── scripts/                        # db-status / context-status / demo / agent-worker / agent-a1~a4 / retire-artifacts
├── verify/                         # 回归测试（Vitest：pnpm verify，60 文件 / 1265 条）
├── docs/                           # 技术文档、方案、故障记录
└── README.md / AGENTS.md / PLAN.md # 项目说明 / AI 速查 / 实施计划
```

## 写一个扩展

往 `src/extensions/blocks/` 加一个文件，模块顶层注册即可，无需改框架任何代码：

```tsx
import { registerBlock } from "@/lib/extensions";

registerBlock({
  kind: "my-org/poll",        // 唯一标识，同名可覆盖内置块
  label: "投票组件",
  description: "给 LLM 看的用途说明",   // 会注入系统提示词
  category: "content",        // 分类（inspector / 块库用）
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
> 详见 [`docs/01-渲染与块管线/故障-扩展入口的循环依赖.md`](./docs/01-渲染与块管线/故障-扩展入口的循环依赖.md)。

## 设计风格

- **主题色唯一来源**：`src/lib/theme/tokens.ts`。色阶、应用变量表、页面区块变量表都在这一处；
  `tailwind.config.ts` 用 `addBase` 插件把它编译成 CSS 变量（`--primary` / `--brand` / `--loom-*` …）
  并生成 `bg-brand` / `text-brand-foreground` 等工具类，**`globals.css` 与组件里不出现颜色字面量**。
  **改主题色只改这一个文件**
- **主色：赭金**（色相 30；2026-12-03 由靛蓝转正——织机隐喻里布是素麻、线是金线，赭金与织布配色同色温）。三个语义**刻意不同值**：
  - `--primary` = `#9B5E22`（`30 64% 37%`，色阶 600）—— 按钮底 / 聚焦环，**白字对比度 5.22:1（过 AA）**，链接压在素麻布面上 4.74:1
  - `--brand` = `#C1731F`（`31 72% 44%`）—— 渐变 / 光晕 / 织线，这些位置不承载正文，可以取更亮的一档
  - `--logo` = 玄墨固定色（`logoBrandHsl` 派生：浅色 `221 39.6% 41.4%` / 深色 `221 38.5% 45.1%`）—— Logo 专用，**不随用户色板旋转**
  - 分工依据：`--primary` 回答"主操作是什么"，`--brand` 回答"Loom 是谁"。合成一个值只能二选一：取亮则按钮字发虚，取稳则整体发灰
- **双表面（织机隐喻）**：素麻（浅色，暖亚麻布面 `40 33% 95%` + 暖墨文字）与夜织（深色，暖黑夜空 `30 16% 5%` + 暖米文字，
  表面饱和刻意压低——背景不要那么浓）；换色板只换"墨与线"，素麻的布面保持亚麻底色（`verify/appearance.test.ts` 锁定）
- **织机三色**（`tokens.ts`）：`--thread` 织线（梭标/缝合线）、`--warp` 经线（竖纹）、`--cloth-line` 布纹线，均随色板旋转换装；
  配套工具类 `weave-field` / `cloth-surface` / `selvedge` 与动效 `weft-in` / `shuttle-sweep` / `thread-draw` / `stitch-pop`
  （`globals.css`，全部进 reduced-motion 清单），过渡统一 `ease-weave`（`cubic-bezier(0.22,1,0.36,1)`）
- **顶栏 / 浮层**：半透明布面色 + `backdrop-blur`，body 顶部 360px 高光
- **图表 / 自绘图 / 画布 / 知识图谱**：用赭调灰阶 + `--chart-*` 数据系列色（两套模式翻转），
  色值同样来自 `tokens.ts`；知识图谱复用现有 `--chart-*` 变量（零新增 token）
- **字体**：自托管 Inter 可变字体（`next/font/local`，latin 子集 48KB）+ PingFang SC / Microsoft YaHei / Noto Sans SC 回退，
  等宽 JetBrains Mono
- **支持深色模式**：`.dark` 覆写应用变量；页面区块的 `--loom-*` 默认值**不**随深色模式变（区块自己的语义变量决定长相）

## 文档

| 文档 | 内容 |
| --- | --- |
| [`docs/00-总览与理念/协作开发入门指南.md`](./docs/00-总览与理念/协作开发入门指南.md) | **协作者上手（保姆级）**：环境准备、克隆、分支、Docker、服务清单、开发规范与排错 |
| [`docs/00-总览与理念/项目计划书.md`](./docs/00-总览与理念/项目计划书.md) | **项目计划书（入门先读）**：项目定位、目标形态、技术要点、红线与优化路线，面向刚接触项目的人 |
| [`AGENTS.md`](./AGENTS.md) | **给 AI 的项目速查**：简介、技术栈、命令、目录约定、硬规矩、常见坑 |
| [`PLAN.md`](./PLAN.md) | 实施计划 v2：已落地盘点、阶段六 Agent 编排里程碑、关键契约与风险 |
| [`docs/05-对话与Agent/Agent编排方案.md`](./docs/05-对话与Agent/Agent编排方案.md) | **阶段六方案**：从"对话入口"到"指令下发 + 提案签收"的任务层，含数据模型、运行时、工具面、四类任务、调度、开源参考与分期验收 |
| [`docs/00-总览与理念/智库理念与LLM-Wiki融合.md`](./docs/00-总览与理念/智库理念与LLM-Wiki融合.md) | 方向文档：三条产品理念 + Karpathy LLM Wiki（前置编译/长效沉淀/动态迭代/零检索查询）与 RAG 的互补架构、开源盘点、已拍板决策 |
| [`docs/04-知识区与Wiki/智库实施方案.md`](./docs/04-知识区与Wiki/智库实施方案.md) | 智库能力层 P0–P3 实施记录：主题页/索引页、三级注入、`wiki_upsert`、SAVE 并入、体检脚本、双链与图谱 |
| [`docs/04-知识区与Wiki/智库可感知方案.md`](./docs/04-知识区与Wiki/智库可感知方案.md) | 感知层四阶段实施记录：模板卡/状态行、知识图谱、整理仪式感、批量导入 |
| [`docs/05-对话与Agent/外部上下文源方案.md`](./docs/05-对话与Agent/外部上下文源方案.md) | 外部内容进水口：信任级三档入口、P0 网页剪藏（已实施）、RSS/Notion 分期与防退化机制 |
| [`docs/03-文档系统与协作/团队协作方案.md`](./docs/03-文档系统与协作/团队协作方案.md) | 文档级共享 ACL 与统一可见性谓词（P0 已实施）、评论/活动流（P1 已实施）、presence 与实时同编的触发条件 |
| [`docs/03-文档系统与协作/上下文系统设计.md`](./docs/03-文档系统与协作/上下文系统设计.md) / [`docs/03-文档系统与协作/上下文系统实现记录.md`](./docs/03-文档系统与协作/上下文系统实现记录.md) | 阶段四方案与实施记录：语义化、混合检索、注入对话 |
| [`docs/03-文档系统与协作/文档系统方案.md`](./docs/03-文档系统与协作/文档系统方案.md) / [`docs/03-文档系统与协作/文档系统P2方案.md`](./docs/03-文档系统与协作/文档系统P2方案.md) | 文档系统：定稿 / 写路径 / 目录·检索·版本·分享（均已实施） |
| [`docs/01-渲染与块管线/项目运作机制与块渲染管线.md`](./docs/01-渲染与块管线/项目运作机制与块渲染管线.md) | 从输入到渲染的完整链路 |
| [`docs/01-渲染与块管线/任务3-块由工具产出.md`](./docs/01-渲染与块管线/任务3-块由工具产出.md) | 工具产块：为什么、怎么做、怎么接真实数据源 |
| [`docs/01-渲染与块管线/按需注入-提示词与工具.md`](./docs/01-渲染与块管线/按需注入-提示词与工具.md) | 提示词与工具的按需注入：三道闸门 |
| [`docs/06-工程与基础设施/可观测性方案.md`](./docs/06-工程与基础设施/可观测性方案.md) | 结构化事件日志：分层、事件清单、环境变量 |
| [`docs/06-工程与基础设施/上线前准备方案.md`](./docs/06-工程与基础设施/上线前准备方案.md) | 多用户隔离、chat 防护、环境管理、运维与合规 |
| [`docs/06-工程与基础设施/自托管与SaaS部署方案.md`](./docs/06-工程与基础设施/自托管与SaaS部署方案.md) | 部署形态：自托管实现与 Docker 化、SaaS 主路 |
| [`docs/00-总览与理念/定位与差异化.md`](./docs/00-总览与理念/定位与差异化.md) | 与 Outline / 飞书的定位差异（AI 是第一作者、文档反哺 AI、权限对 AI 生效） |
| [`docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md`](./docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md) | UI 重构与工件线退役（P1–P8 已实施）：织机设计语言、左轨、⌘K、赭金转正 |
| [`docs/00-总览与理念/未来可能的扩展（暂不做）.md`](./docs/00-总览与理念/未来可能的扩展（暂不做）.md) | 刻意不做的增量 + 触发条件（接真实数据源 / 代码预览块 / 引用块 / 事件回传） |
| [`docs/00-总览与理念/相关论文选编.md`](./docs/00-总览与理念/相关论文选编.md) | 与项目方向契合的论文清单（上下文工程、代理式 RAG、人机协作知识治理） |

> 完整文档索引（含三维块、流式渲染、画布、测试体系、踩坑记录等）见 [`AGENTS.md`](./AGENTS.md) 第 10 节。

## 当前进度

- **富渲染对话与文档载体已完成**：块协议 10 类、工具产块、就地编辑、定稿/编辑/目录/标签/检索/版本/导出/分享。
- **上下文语义已完成**：摘要/标签/类型（人改冻结）、pgvector 混合检索、意图闸门 → 注入 → source 引用——见
  [`docs/03-文档系统与协作/上下文系统实现记录.md`](./docs/03-文档系统与协作/上下文系统实现记录.md)。
- **智库能力 P0–P3 已完成（2026-12-01）**：主题页/索引页、三级注入、`wiki_upsert` 整理进收件箱、
  SAVE 段落去重并入、体检脚本 + 事件、`[[双链]]` + 反链 + 图谱。
- **智库可感知四阶段已完成（2026-12-01）**：模板卡/状态行、知识图谱（2D/3D）、
  整理卡 + 鲁姆联动 + 注入横幅、Markdown 批量导入——见 [`docs/04-知识区与Wiki/智库可感知方案.md`](./docs/04-知识区与Wiki/智库可感知方案.md)。
- **外部上下文源 P0 网页剪藏已实施（2026-12-03）**：URL → 正文提取 → 收件箱草稿（带出处），
  签收才转正；P1 RSS / P2 Notion 未排期——见 [`docs/05-对话与Agent/外部上下文源方案.md`](./docs/05-对话与Agent/外部上下文源方案.md)。
- **团队协作**：P0 共享 ACL + 统一可见性谓词已实施；P1 块级旁注评论、@ 提及、活动流已实施（2026-12-03）。
- **Agent 编排（阶段六 A0–A4）已完成（2026-12-03）**：任务模型 + worker、任务台与提案签收、
  收件箱整理、文档体检与编辑提案、每日简报 + 定时调度、主题页编译——见
  [`docs/05-对话与Agent/Agent编排方案.md`](./docs/05-对话与Agent/Agent编排方案.md) §十三。
- **自托管底座**：邮箱魔法链接 + 多用户隔离 + 临时演示部署（`pnpm demo`）；数据库为 Docker 容器 `loom-db`。
- **UI 重构（2026-12-03）**：织机壳 + 左轨导航、⌘K 命令面板、素麻/夜织双主题、
  交互织机首页与知识织锦、赭金转正——见 [`docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md`](./docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md)。
- **工件整页线与 `/projects` 已退役（2026-12-03）**：存量由 `scripts/retire-artifacts.ts`
  一键转成文档；`/p/<shareId>` 仍兼容渲染历史工件快照。
- **MCP 只读出口已实施（2026-12-03）**：`pnpm mcp:server` 起 stdio 服务，Cursor / Claude Desktop
  等工具直接检索与阅读智库（权限与站内一致）——见 [`docs/05-对话与Agent/MCP服务端方案.md`](./docs/05-对话与Agent/MCP服务端方案.md)。
  **在 Qoder 里一句话接入**：`/loom-mcp`（项目级 skill，自动完成检查、注册与验证）。
- **可观测性与回归**：pino 结构化事件；`pnpm verify` 60 文件 / 1265 条断言全过。

**接下来往哪走**：阶段六已全部落地，供给侧「可编译主题簇」建议信号已上线（任务台一键下发）。
未排期的增量（团队任务分配、RSS 订阅与 Notion 直迁、按真实检索频率选题、索引页自动维护）
见 [`PLAN.md`](./PLAN.md) §2「阶段六之后」。

刻意不做、等条件成熟再取的增量见
[`docs/00-总览与理念/未来可能的扩展（暂不做）.md`](./docs/00-总览与理念/未来可能的扩展（暂不做）.md)。
