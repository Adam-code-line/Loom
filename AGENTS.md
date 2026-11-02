# AGENTS.md

> 给 AI 的项目速查。目标是**读完这一页就能动手**，不用再翻源码查结构。
> 内容过期时请顺手更新这一页。
>
> 语言：代码注释与文档一律**简体中文**；提交信息中文。
> 包管理器：**pnpm**（不要用 npm / yarn，仓库锁的是 pnpm-lock.yaml）。

---

## 1. 三十秒版本

Loom 是一个 **AI 对话的富渲染、富交互平台**（Next.js 15）。
AI 的回复不是"一段文字"，而是**一串类型化块**——流式解析、逐块渲染，块还能点、能改、能回问。

最重要的四条规矩（违反了会出真故障）：

1. 扩展文件**只能** `import { … } from "@/lib/extensions"`。写 `@/lib/extensions/loader` 会成环，
   表现为 `Cannot read properties of undefined (reading 'registerXxx')`。
2. **改颜色只改 `src/lib/theme/tokens.ts`**。其它任何文件（含 `globals.css`）都不写颜色字面量。
3. 改完跑 `npx tsc --noEmit` + 相关 `verify/*.ts`。构建通过不等于运行时对——涉及扩展加载的改动要
   真正起一次服务验证（那条循环依赖故障就是在打包后才暴露的）。
4. 服务端的 QueryClient **必须每次请求新建**（`makeQueryClient()`）。Node 里模块级单例会被所有
   请求共享，用户 A 的对话数据会被用户 B 读到（见 §5.5）。

---

## 2. 技术栈

| 层 | 选型 | 备注 |
| --- | --- | --- |
| 框架 | Next.js 15（App Router + Turbopack dev） | React 19 |
| 语言 | TypeScript 5.6，`strict: true` | 路径别名 `@/* → src/*`、`~/* → 项目根` |
| 样式 | Tailwind 3.4 + CSS 变量 + `tailwindcss-animate` | shadcn 风格（`components.json`） |
| 图标 | lucide-react | |
| 校验 | Zod 3 | **块的 schema 是单一事实来源**：校验 + 编辑表单 + 提示词示例都从它派生 |
| LLM | Vercel AI SDK 3 + `@ai-sdk/{openai,anthropic,google}` | 另有自写的 OpenAI-兼容适配，覆盖任意网关 |
| 数据 | Prisma 5 + PostgreSQL 18（本机） | 7 张表。`DATABASE_URL` 在 `.env`（见 §8.5）；缺省兜底 `localhost:5432/loom`（不含密码） |
| 运行时 | Node ≥ 20 | 扩展注册在 `instrumentation.ts` 启动时预加载 |
| 客户端缓存 | TanStack Query 5.105 + `idb-keyval` | 对话取数 / 缓存 / IndexedDB 持久化。**所有 `@tanstack/*` 必须同版本**（peer 会卡），见 §5.5 |

**没有**的东西：没有全局状态管理库（服务端数据走 Query，本地 UI 状态用模块级缓存 + 订阅）、
没有组件库依赖（shadcn 风格手写）、没有测试框架（回归靠 `verify/` 下的脚本）。

> 2026-10-30 已从 SQLite 迁到本机 PostgreSQL（记录见 `docs/对话缓存方案.md` §12）。
> 原 `data/app.db` 已停用，保留作备份。业务代码一行没改。

---

## 3. 常用命令

```bash
pnpm install                 # 安装

# ---- 数据库（本机 PostgreSQL 18）----
pnpm db:status               # 连通性 + 各表行数；排查问题先跑它
pnpm db:studio               # Prisma Studio：浏览器里看/改数据
pnpm db:psql                 # 进 psql（提示输密码）
pnpm db:generate             # 生成 Prisma Client（改 schema 后必做，首次克隆也要）
pnpm db:migrate              # 建迁移并应用（改 schema 走这个）
pnpm db:push                 # 直接同步表结构，不留迁移历史（开发期图快）
pnpm db:reset                # 清空重建（有确认提示，别一路回车）
pnpm db:up                   # 启动 Postgres 服务（需管理员终端）
pnpm db:down                 # 停止 Postgres 服务

# ---- 环境变量 ----
# .env        必需：DATABASE_URL。放错文件会踩坑，见 §8.5
# .env.local  可选：LLM 的 API Key；不填进演示模式
cp .env.local.example .env.local   # 可选：填 Key

pnpm dev                     # 开发（Turbopack），http://localhost:3000
pnpm build                   # 生产构建
pnpm start                   # 起生产服务
pnpm typecheck               # tsc --noEmit（等价于 npx tsc --noEmit）
pnpm lint                    # next lint
pnpm verify:blocks           # 唯一挂了 script 的回归脚本
```

数据库是**独立的 Windows 服务**（`postgresql-x64-18`，开机自启），**不随 `pnpm dev` 启停**。
Prisma 是懒连接——`pnpm dev` 起成功不代表库通了，打开 `/projects`（会查库）才算真验证过。
连不上先跑 `pnpm db:status`，它会直接告诉你该执行哪条命令。

回归脚本（都是 `npx tsx verify/<name>.ts`，只依赖 `src/lib/**`，不 import 组件、不发 HTTP）：

| 脚本 | 验证什么 |
| --- | --- |
| `landing.ts` | 首页数据：展示的块 kind 都已注册、文案无空值、链接是站内路由、**数量没被写死** |
| `blocks-parser-incremental.ts` | 流式增量解析：块 id 跨帧稳定、定型块复用同一对象引用 |
| `block-cache.ts` | 块解析缓存：按消息分桶、淘汰最旧而非全清（机制见 `docs/block-cache.md`） |
| `block-patch.ts` | 就地编辑回写：只换改动的那一段、未知字段保留、块 id 稳定 |
| `block-to-artifact.ts` | 对话块 → 工件的折算 |
| `table-form-blocks.ts` | 表格块 / 表单块：解析、编辑、转工件 |
| `tool-blocks.ts` | 工具产块：注册、参数 → JSON Schema、服务端围栏一定能解析 |
| `prompt-engineering.ts` | 每个块的 example 必须通过自己的 schema；清单按需注入 |
| `packs.ts` | 扩展包：能力降级、显式禁用、barrel 无循环依赖 |

起服务验证扩展加载改动（关键，别省）：

```bash
pnpm build
node node_modules/next/dist/bin/next start -p 3111
curl -s http://127.0.0.1:3111/api/extensions      # 应 200，且 stderr 无 instrumentation 报错
```

---

## 4. 目录约定

```
src/
├── app/
│   ├── c/[conversationId]/      对话主页（/c/new 新建）——产品主入口
│   ├── workspace/[id]/          工件 = 块的仓库 / 收藏夹（只读浏览 + 移除 + 发布）
│   ├── projects/                对话列表 + 工件列表
│   ├── p/[shareId]/             公开分享（服务端组件，读快照，不依赖工作台）
│   ├── settings/extensions/     扩展管理
│   └── api/                     chat / models / conversations(+messages) / artifacts / publish / extensions
├── content/
│   └── landing.ts                  首页全部文案（改首页文字只改这里）
├── components/
│   ├── chat/                                          ChatPanel / MessageList / ChatBlock（就地编辑入口）/ BlockActions（转工件）
│   ├── render/                  BlockScheduler + 各类块渲染器 + CodeBlock（Markdown 代码块：语言标签 / 复制 / 下载）
│   ├── blocks/                  工件白名单区块（hero / features / faq / cta / stats / gallery / testimonial / footer / text）
│   ├── workspace/               WorkspaceShell（块仓库）/ PublishControl / FieldControl
│   └── providers/               QueryProvider（Query + devtools + IndexedDB 持久化）
├── lib/
│   ├── query-client.ts          ★ QueryClient 工厂（**服务端 per-request**）+ 持久化常量
│   ├── queries/                 conversation.ts（客户端 fetch）/ .server.ts（服务端直查库）
│   ├── extensions/              ★ 扩展机制核心：registry / loader / builtins / types
│   ├── llm/                     Provider 接口 + SSE 解析 + 各家适配 + 工厂
│   ├── chat/                    blocks-schema（块协议）/ blocks-parser（增量解析）/ system-prompt（八节，按需拼装）/ block-catalog（页面积木 + 组件两级清单）/ block-examples（示例生成 + 意图规则 + BM25 词法检索） / builtin-tools（emit_*）
│   ├── observability.ts         ★ 结构化事件日志门面层（logEvent / logEventOnce / installSink），排查静默失效的唯一抓手
│   ├── observability-node.ts    服务端：把 AsyncLocalStorage 注册进门面层（turn 上下文）
│   ├── observability-pino.ts    服务端输出层：pino + redact + 落盘（只在 instrumentation 里 import）
│   ├── artifacts/               types / store（模块级缓存 + 400ms 防抖落库）/ promote（对话→工件）/ themes / normalize
│   ├── schema/inspector-fields  Zod → 编辑表单字段（同时服务对话就地编辑与提示词目录）
│   ├── theme/tokens.ts          ★ 全项目颜色唯一来源
│   ├── hooks/                   use-chat-stream（SSE 消费）/ use-conversation-sync（消息幂等同步）
│   └── db.ts / db-mappers.ts    Prisma 单例 / 行↔应用层映射
├── extensions/                  ★ 用户扩展点（唯一该放扩展的地方）
│   ├── blocks/ providers/ themes/ tools/ packs/
│   └── index.ts                 新增扩展文件后在这里加一行 import
└── instrumentation.ts           启动时预加载注册表
```

**放东西的地方**：新增块 → `src/extensions/blocks/`；新增 LLM 供应商 → `src/extensions/providers/`；
新增 AI 可调用工具 → `src/extensions/tools/`；一组同进同退的扩展 → `src/extensions/packs/`。

---

## 5. 核心概念速查

### 5.1 块协议

AI 在回复里写**围栏**，客户端增量解析成块：

````
```chart
{ "type": "bar", "data": [...] }
```
````

7 种 kind（`src/lib/chat/blocks-schema.ts`）：`markdown` / `component` / `chart` / `canvas` /
`table`（可排序、点行追问）/ `form`（输入回传）/ `artifact`（整页提案）。

要点：

- **一个 Zod schema 三用**：校验渲染、派生编辑表单（`inspector-fields`）、生成提示词 few-shot 示例
  （`BlockSpec.example`）。所以**新增块必须给 `example`**，否则提示词里没示例，模型更容易写错；
  `verify/prompt-engineering.ts` 会断言这件事。
- **块 id 必须在流式过程中保持稳定**，定型块复用同一对象引用 —— 这是渲染层 `React.memo` 的前提。
- 解析失败**不抛错**，退化成源码文本。所以"模型写坏 JSON"表现为用户看到一坨 JSON，而不是报错。

### 5.2 扩展注册表

`src/lib/extensions/registry.ts` 是全局 Map 集合；注册顺序编排在 `loader.ts` 的 import 列表里
（`reset → builtins → @/extensions`，后写者胜，因此**用户扩展可覆盖内置**）。

注册函数：`registerBlock` / `registerProvider` / `registerTheme` / `registerTool` / `registerPack`。

扩展包（`registerPack`）= 一组扩展 + 能力声明（`network` / `storage` / `tools` / `vision`）。
**门禁在加载期**：缺能力则 `register()` 根本不被调用，包里的东西不会进提示词与工具清单。
三种不激活都留原因（缺能力 / `LOOM_DISABLE_PACKS` / register 抛错），`GET /api/extensions` 一次答清。
`vision` 默认**不给**——它取决于当前模型，加载期判断不了。

### 5.3 数据怎么流

```
输入 → POST /api/chat → Provider.streamChat（NDJSON 流）
     → 工具循环（模型调 emit_* → 服务端执行 → 块以围栏文本写回同一条流）
     → 客户端 use-chat-stream 逐帧消费
     → blocks-parser 增量解析 → BlockScheduler 分发 → 各块渲染器
     → use-conversation-sync 按 id 幂等回写（POST /api/conversations/[id]/messages）
```

块从对话到工件的唯一通路：对话里块上的「转工件」/「整条转工件」（`BlockActions`）→
`promote.ts` 折算 → `store.createAndSave` → 跳转 `/workspace/<id>`。

历史消息的加载**不在这条链上**：`page.tsx` 服务端预取 → `dehydrate` → `HydrationBoundary`
→ 客户端 `useQuery` 命中 → `ChatPanel` 内层才挂载（详见 §5.5）。

### 5.4 工件（不是页面编辑器）

工件 = **一批块的收藏**。`/workspace/[id]` 只做：展示每块（用它自己的渲染器）、移除块、改名、
发布/删除工件。**没有** iframe 预览、检视器、区块库、台内对话（已按计划删除）。
改内容请在对话里让它重新产出一块。

分享：`POST /api/publish` 生成冻结快照，`/p/<shareId>` 服务端渲染；重复发布复用同一 shareId，链接不变。

### 5.5 对话缓存（TanStack Query）

对话的**消息**不走 RSC props 了，走 Query。四条路径分别落在哪：

```
首屏（刷新 / 分享进入）   page.tsx 服务端预取（queryFn 直接查库，不发 HTTP）
                        → dehydrate → HydrationBoundary → 客户端首帧命中，不 loading
切换对话                 命中内存缓存 → 不发请求（staleTime 5 分钟）
刷新                     走 SSR 预取；IndexedDB 里那份更旧，不会被采用
断网时切换对话           IndexedDB 兜底 ← 这才是持久化的作用，不是"刷新更快"
```

> 别把"刷新秒开"算到 IndexedDB 头上：那是**服务端预取**做到的。刷新时服务端已经查库并把数据
> 随 HTML 下发了，磁盘里那份反而更旧（合并时按 `dataUpdatedAt` 比较，不会覆盖新的）。

**四个关键位置**：

| 位置 | 要点 |
| --- | --- |
| `src/lib/query-client.ts` | `makeQueryClient()`——**服务端每次请求新建**，单例会跨用户串数据。`staleTime` 5min / `gcTime` 30min / `CACHE_BUSTER` |
| `src/lib/queries/conversation.ts` / `.server.ts` | 同一个取数**两份实现**：客户端 fetch、服务端查库（Prisma 在浏览器跑不了）。**改结构要一起改** |
| `src/components/chat/ChatPanel.tsx` | 三层：外壳取数，**数据就绪才挂内层**——`useChatStream` 的消息状态只在挂载那一刻初始化一次，晚到的数据进不去。`key` 只加在最内层的 `ChatStream` 上（见 §5.6） |
| `src/components/providers/QueryProvider.tsx` | `persistQueryClient` 落 IndexedDB。没用官方器的 `<PersistQueryClientProvider>`（它在恢复完成前挂起子树，SSR 首屏会白一下） |

**失效用 `setQueryData`，不要用 `invalidateQueries`**：后者只是把条目标成 stale，下次读仍会
**先返回旧数据**再后台刷新；而 `ChatPanel` 的消息状态在挂载那一刻就定了，旧数据一进去就出不来
——表现为"切走再切回，看到编辑前的内容"。保存成功后直接把最新的 `messages` 写进去，最准且省一次
往返（在 `use-conversation-sync` 里）。删除对话用 `removeQueries`——浏览器后退是真实场景，留着
缓存会显示一条已经不存在的对话。

**这条规则有边界，区分依据是"数据被怎么读"**：

| 读法 | 失效方式 | 例子 |
| --- | --- | --- |
| **挂载那一刻初始化一次**，之后不再读 | **必须** `setQueryData` 写最新值 | 对话消息（`useChatStream` 的 `useState`） |
| **每次渲染都读**，React 会自然重渲染 | `invalidate` 即可（刷新期间旧数据仍在，不会闪一下空白） | 侧边栏的历史列表 `["conversations"]`、工件列表 `["artifacts"]` |

侧边栏这两个列表也走缓存（`conversationsKey()` / `artifactsKey()`），刷新时机是
**保存成功后 invalidate**（在 `use-conversation-sync`）——和以前"saving 的下降沿 → `reloadKey`"
是同一个时机，但改由数据侧驱动，不用再把信号从 ChatPanel 一层层传下去。

### 5.6 `key` 的范围要收到最小

`useChatStream` 的消息状态只在挂载那一刻初始化，所以切换对话**必须**重挂——但**只有它需要**。
以前 `key` 加在整个 `ChatPanel` 上，于是顶栏、侧边栏全跟着重建：搜索词清空、列表滚回顶部、
每次切换都把列表重新拉一遍。

现在是三层，`key` 只加在最内层：

```
ChatPanel（外壳）     取数；不重挂（queryKey 变了，useQuery 自己会换数据）
└ ChatPanelInner      顶栏（模型选择）+ 侧边栏；**不重挂**
  └ ChatStream        key={conversationId}；**唯一重挂的部分**
```

代价：顶栏要显示的值（标题 / 保存状态 / 用量）**产生在重挂的部分、消费在不重挂的部分**，
所以 `ChatStream` 用 `onMetaChange` 把 `StreamMeta` 报给上层。切换对话时上层还要立即作废
上一份上报值，否则顶栏会先闪一帧**上一个对话**的标题——用"渲染时调整 state"处理（会立即
重渲染，不会把那帧旧内容提交到 DOM）。

两条教训：

1. **会被重挂的组件不要自己 fetch**：数据走缓存，重挂时直接命中，既不等也不请求。
2. **`key` 只包真正需要重新初始化的那部分**，别顺手把 UI 状态（搜索词、展开状态、
   滚动位置）也搭进去。

**改了缓存里的数据结构就改 `CACHE_BUSTER`**（`src/lib/query-client.ts`）：给 `ChatMessage` 加字段、
改 queryKey 结构、换序列化方式都要改。否则"有旧缓存的用户"会拿旧结构跑新代码——这类问题只在他们
身上出现，很难复现。

调试：`pnpm dev` 后左下角有 devtools 浮标，直接看 query 的 `fresh` / `stale` / `fetching` /
`inactive` 标签，比去 Network 面板数请求快得多。生产不加载（dynamic import + `NODE_ENV` 判断）。

### 5.7 新对话的侧边栏占位条目

新对话的第一条消息发出后，服务端要等**这轮回复结束**才建会话（接口是"整批消息 + 会话
一起落库"）。在那之前侧边栏什么都不显示，用户会以为"发出去了但这轮没被记住"。所以插一条
**客户端的假行**：长得像一条对话、带 loading 指示、**不可点**（服务端还没有它）。

传递链（跨越"重挂的那层"和"不重挂的那层"，所以走 §5.6 那条上报通道）：

```
ChatStream（重挂）  StreamMeta.pendingPreview
  → ChatPanelInner（不重挂）→ ChatSidebar → SidebarContent 的 PendingRow
```

两个容易写错的点，都跟"谁先到"有关：

1. **判据用路由参数 `conversationId`，不要用 `sync.conversationId`**。后者在保存成功
   那一刻就有值，而那时列表可能还没刷新完 → 占位先撤、真实条目还没到，中间空一帧。
   路由参数在 `/c/new` 期间恒为 `null`（`replaceState` 不改 React 的 props），所以这个
   信号会一直保持到侧边栏真的看到那条对话。
2. **撤下的判据是"列表里有没有当前会话"**，不是"保存成功没有"——理由同上，中间有几百
   毫秒。用前者，占位会一直显示到真实条目真的进列表，衔接是平滑的。

### 5.8 按需注入（提示词 / 工具）

**一句话：提示词按本轮输入裁剪，工具是全量注入。** 详见 `docs/按需注入-提示词与工具.md`。

三道闸门，越早越硬（L0 没过则 L1/L2 连看都看不到）：

| 层 | 位置 | 判据 |
| --- | --- | --- |
| L0 加载期门禁 | `registry.registerPack` | 缺能力 / `LOOM_DISABLE_PACKS` / `register()` 抛错 → 块与工具不进注册表 |
| L1 模型 / 网关能力 | `/api/chat` 每次请求 | `supportsTools === true`；网关不认 `tools` 时去掉工具重试一次（只在启动阶段） |
| L2 本轮输入 | `buildChatSystemPrompt(userText)` | `INTENT_RULES` / `PAGE_INTENT` 关键词 **∪ BM25 词法检索**（`lexicalComponentPicks`）+ 签名上限 6 |

改动时最容易踩的四点：

1. **`system-prompt.ts` 的第八节（整页提案）只有命中 `PAGE_INTENT` 才注入。**
   不要把它挪回"总是注入"——Loom 现在的定位是富渲染 / 富交互对话，不是页面生成；
   无条件出现就会把模型往"答什么都生成一张落地页"上带。
2. **手写围栏那节删不掉。** 提示词在**客户端**生成，而"当前模型支不支持工具"只有服务端
   知道（`ModelInfo.supportsTools` + 网关 400），所以工具优先与手写兜底两条路都必须教。
3. **组件清单是两级的**：索引行（kind + label + `description`）永远全给，
   props 签名只给"预取命中"的 kind（或注册表 ≤ `FULL_DETAIL_LIMIT=6` 时全给）。
   这是"扩展块越来越多"不被提示词长度拖垮的关键，别改回全量签名。
4. **签名预取是两条路取并集**：`INTENT_RULES` 正则（人工确认的强关联）
   + `lexicalComponentPicks()`（MiniSearch BM25，补英文点名 / 错字 / 未登记规则的扩展块）。
   词法那条路用**相对分数门槛**（≥ 最高分 × 0.3）切噪声——BM25 的绝对分没有稳定阈值可用。
   它只是锦上添花：任何异常都 try/catch 兜住，退化成"只有正则命中"，不许影响提示词生成。
5. **第 4 节的围栏示例也是按需的**（`pickFenceKinds`）：命中的 kind 给完整 JSON 示例 +
   写法约束，没命中的只留一行摘要（仍点明 info string，模型知道有这条路）。
   两条例外不许删：**保底**（什么都没命中时至少留 `table` + `chart`，否则模型连围栏
   长什么样都没见过）、**component**（命中任一组件就必须给 component 围栏完整示例，
   不然它拿到了 props 签名却不知道外层怎么包）。
   实测：普通提问 4002 → 3193 字，明确要页面 5503 → 4480 字。

> `BlockSpec.description` 会被注入提示词，它不是注释。扩展作者写"什么时候用它"，
> 比写"它是什么"有用——它同时也是 BM25 索引的检索字段，决定了块能不能被预取命中。

> 组件签名的完整策略（含"没签名就禁用、降级 Markdown"的兜底，以及
> `describe_component` / `emit_component` 两个自主检索工具）见
> `docs/组件签名获取策略.md`。

### 5.9 可观测性（静默失效的唯一抓手）

这套系统里有好几处**失败了但没人看得到**：围栏写坏退化成源码文本、组件签名没喂进去
模型就不用那个块、`emit_component` props 写错被自愈掉了。所以所有静默路径都要打事件
（`src/lib/observability.ts`，一行一条 JSON，前缀 `[loom]`，`grep "[loom]"` 即可读）。

分层（完整选型与分期见 `docs/可观测性方案.md`，**P0 已实施**）：

```
调用点 logEvent("x", {...})   ← 不变
语义层 事件清单 + 字段约定      ← 不变，这个项目的资产
门面层 observability.ts        ← 级别 / schema / turn 上下文 / sink 分发（零依赖）
输出层 默认 console | 服务端 pino(P1) | 测试内存 sink   ← 靠 installSink() 换
```

- **turn 上下文**：`/api/chat` 把整轮包进 `withTurnContext({ turnId, providerId, model })`，
  ALS 沿异步链传播，于是 `tool.call` / `component.emit` 自动带 `turnId`
  ——`grep '"turnId":"xxx"'` 就是"这一轮发生了什么"。ALS 在
  `observability-node.ts`（**服务端专用**：门面层会被打进客户端 bundle，
  不能静态 import `node:async_hooks`）。
- **级别**：正常路径 debug、偏差 warn、工具自己炸了 error；`component.emit ok` 是 info
  （成功率的分母）。不传就按 `defaultLevel()` 的映射来，调用点可以不写。
  `LOOM_LOG_LEVEL=warn` 可把门槛抬起来。
- **schema**：每条事件带 `v`（当前 1）+ `level` + `event` + `ctx?` + 字段。
  字段**只留标量**（非标量会被 `pickScalars` 换成类型标记）。
- **服务端输出层是 pino**（`src/lib/observability-pino.ts`），由 `instrumentation.ts`
  一处装配；门面层与调用点都不知道下游是谁。环境变量：

  | 变量 | 默认 | 作用 |
  | --- | --- | --- |
  | `LOOM_LOG_LEVEL` | 门面层 `debug` / pino `info` | 级别门槛（两条闸门叠加 → 生产默认只留 info+） |
  | `LOOM_LOG_FILE` | 空（走 stdout） | 落盘，自动建目录、追加写 |
  | `LOOM_LOG_PRETTY` | 关 | `1` = pino-pretty（彩色、字段折叠，走 worker 线程，仅开发）；`plain` = 零依赖的一行（不起 worker，适合没装 devDependencies 的环境） |
  | `LOOM_LOG` | 开 | `0` = 全关 |

  sink 与 ALS 都挂在 **globalThis** 上：`instrumentation.ts` 与 Route Handler
  **不共享模块实例**，装在模块变量里会"装了等于没装"。

`ctx` 里除了 `turnId`（串**单轮**）还有 `conversationId`（串**整段对话**）——
后者由前端在 `/api/chat` 请求体里回传（`useChatStream` 的 `conversationId`）。
`/c/new` 的**第一轮**没有它（会话"用到才建"，那时还没 id），那一轮只能靠
turnId + 时间相邻关联；会话建好后由 `ChatPanel` 用 `setConversationId` 补进
stream（路由参数在 `replaceState` 下不会更新，必须这样补），之后每一轮都带上。

| 事件 | 打在哪 | 回答什么 |
| --- | --- | --- |
| `chat.tools` | `/api/chat` | 本轮到底带没带工具（`supportsTools` / `tools` 数）；`gateway_rejected_tools` = 网关不认 tools |
| `tool.call` | `tool-runner` | 每次工具调用的结果：`block` / `text` / `invalid_args` / `unknown_tool` / `error` |
| `component.describe` | `builtin-tools` | 模型查了哪些 kind、`unknown` 里哪些没注册（= 它在猜名字） |
| `component.emit` | `builtin-tools` | 组件块成功率：`ok` / `invalid_props`（带原因）/ `unregistered` |
| `block.degraded` | `blocks-parser` | 围栏写坏 → 静默降级。`json_parse_failed` / `bare_array` / `not_an_object` / `schema_invalid`（带字段路径） |
| `prompt.picks` | `system-prompt` | 本轮预取挑中了什么（regex / lexical / signature / fence）+ 提示词长度 |

三条硬规矩：

1. **事件里只记结构与原因，不记内容**。不落用户正文、不落 props 的具体文案
   （表格里可能有姓名和金额）。要定位就靠 `reason` + `issues`（字段路径 + 错误码）。
2. **服务端常开，客户端只在开发模式打**（`observability.ts` 里的 `enabled()`）。
   别把它改成生产环境也往用户控制台刷。
3. **流式期间会被反复解析的路径用 `logEventOnce`**（一条坏围栏会被重解析几十次，
   每次都打等于刷爆控制台）。
4. **想换日志后端只改 sink**（`installSink()`），别去改调用点——这就是门面层存在的理由。
   换 pino / 接 OTLP / 接 Loki 的改动都只落在 `instrumentation.ts` 一个文件里。

常用查询：

```
grep '"turnId":"xxx"'                                  # 某一轮发生了什么
grep '"conversationId":"xxx"'                          # 整段对话发生了什么
grep '"event":"component.emit"' | grep -c '"outcome":"ok"'   # 组件块成功数
LOOM_LOG_LEVEL=warn pnpm dev                           # 只看异常，正常路径不刷
LOOM_LOG_FILE=./logs/loom.log pnpm start               # 落盘（默认走 stdout）
LOOM_LOG_PRETTY=1 pnpm dev                             # 行内人类可读格式
```

> 想调提示词/清单之前先查这些事件：它们能区分"模型不想用"和"我们没喂进去"。
> `npx tsx verify/observability.ts`（37 项）会断言每个事件都真的会打出来，
> 并守住级别映射、schema 版本、turn 上下文、"换 sink 不改调用点"，
> 以及 pino 那条路（落盘、redact、级别过滤、环境变量装配）。

---

## 6. 主题色与样式约定（重要）

**唯一来源：`src/lib/theme/tokens.ts`。** 同目录的 `mode.ts` 管的是另一件事——
明暗模式的存储与切换（配色不在这里，它只决定"什么时候挂上 `.dark`"）。
不要在任何其它地方写颜色字面量——包括 `globals.css`、组件内联 `style`、SVG 属性。

派生关系（都在 `tokens.ts` 里）：

```
BRAND_HUE(214) → BRAND_HSL[50..900] → BRAND_HEX（同一份推导，不会失配）
                                    → APP_TOKENS.light/dark（--primary / --brand / --ring …）
                                    → PREVIEW_TOKEN_DEFAULTS（--loom-* 工件变量默认值）
NEUTRAL_HEX → 灰阶（背景 / 卡片 / 文字 / 图表数据系列）
SHADOW_INK  → 阴影（独立常量，不跟 --foreground 走，否则深色模式阴影会发光）
```

落地方式：`tailwind.config.ts` 用 `addBase(baseCssVars())` 把它写进 `:root` / `.dark`，
并把 `brand` 加进配色表（`bg-brand` / `text-brand-foreground`）。

规则：

| 场景 | 用什么 |
| --- | --- |
| 按钮底 / 聚焦环 | `--primary`（宇宙蓝 `#2C61DD`，600 步进，白字 5.44:1） |
| Logo / 渐变 / 光晕 / 星点 | `--brand`（更亮的 `#3E69EA`）——**不承载正文**，所以可以比 `--primary` 亮 |
| 装饰位置（卡片底、徽章、图标容器、图表数据系列） | 中性灰阶，**禁止用品牌色** |
| 功能色（成功 / 警告 / 错误） | `APP_TOKENS` 里各自的独立值，不并入品牌色系 |
| 工件内容区块（hero / features …） | 只引用 `--loom-*`，不要写死色值 |
| **图表 / 画布**（ChartBlock / CanvasBlock） | `--chart-1..5` / `--chart-grid` / `--chart-axis`，**必须是变量**（见下） |
| 色卡、提示词示例色 | `BRAND_HEX` / `NEUTRAL_HEX`（这些位置喂不进 CSS 变量） |

**改主题色**：改 `tokens.ts` 一处，整套（应用 + 工件品牌主题 + 阴影）自动跟随。
**新增颜色**：先归类（品牌 / 中性 / 功能），加到 `tokens.ts`，不要就地写字面量。

**图表色必须是变量，不能是常量**（2026-11-01 修的 bug）：`ChartBlock` 以前直接引用
`NEUTRAL_HEX`（slate 常量），深色模式下柱子是接近黑的深灰、压在近黑的卡片上基本看不见。
"颜色只有一处定义"守住了，但"哪个灰要跟着明暗模式翻转"没人守。现在规则是：

- 系列色用 `--chart-1..5`：**浅色模式从深到浅，深色模式从浅到深**（两套值必须不同）；
  网格线 `--chart-grid`、轴标签 `--chart-axis` 同理。
- SVG 里一律用 **内联 style**（`style={{ fill: "hsl(var(--chart-1, …))" }}`），
  不用 presentation attribute —— 属性形式对 `var()` 的支持并不可靠。
- `var()` 的**回退值要写 HSL 分量**（`222 47% 11%`）而不是 hex，
  否则 `hsl(var(--chart-1, #0F172A))` 解析失败。
- 悬浮高亮以前写死 4% 黑，深色下等于没有 → 改成 `hsl(var(--foreground) / 0.06)`。

`npx tsx verify/theme-tokens.ts` 会守住这些（两套模式都有值、深浅真的翻转、渲染器不含硬编码色值）。

**调底色是联动的，不是改一个数**：压暗 `--background` 会**同时**压低所有文字的对比度，
而 `--muted-foreground` 是最先掉出 AA（4.5:1）的那一个（实测：背景从 98% 压到 95% 时，
它留在 46% 就只剩约 4.3:1，必须跟着压到 42%）。同理 `--border` 要跟着压一档，否则会被
新底"吃掉"。改完至少重算两组：`正文 / 背景`、`次要文本 / 背景`。

工件主题切换是"换一组 `--loom-*` 变量"（`src/lib/artifacts/themes.ts`，4 套：中性灰 / 品牌蓝灰 /
暖调 / 深色）。`.dark` **不**覆盖 `--loom-*`——工件长什么样由工件主题决定，与应用明暗模式无关。

**首页背景层**：`globals.css` 里的 `.cosmic-field`（星云 + 星点 + 细网格）与 `.cosmic-drift`
（30s 极慢漂浮，`prefers-reduced-motion` 时自动关闭）。纯 CSS 渐变合成，**不引图片、不用 canvas**。
颜色只引用 `--brand`，所以换主题色时背景自动跟随。要改背景请改这里，不要在组件里叠内联渐变。

### 6.1 明暗模式：真相在 DOM，不在 React

深色配色写在 `tokens.ts` 的 `APP_TOKENS.dark`，由 Tailwind 写进 `.dark`（`darkMode: ["class"]`）。
所以做暗色模式剩下的唯一一件事是：**决定什么时候给 `<html>` 挂上 `dark` 这个类**。

机制（`src/lib/theme/mode.ts` + `src/lib/hooks/use-theme.ts`）：

1. **首屏脚本内联在 `layout.tsx` 的 `<head>`**，同步执行（读 localStorage → 挂 class）。
   它必须在首次绘制**之前**跑：放到 React 里做，深色用户每次刷新都会先闪一帧浅色。
   它改了 `<html>` 的 class，所以服务端渲染结果与客户端 DOM 不同——
   `suppressHydrationWarning` 是为这个存在的，别删。
2. **真相是 DOM class + localStorage。** `useTheme()` 只做两件事：把用户的选择写进去、
   把"当前实际是什么外观"报给组件（用来画图标）。**不要**再用 store 存一份"当前主题"——
   那会变成第二份真相，还要写同步代码；而首屏那次无论如何得靠脚本（§6.1 的教训和
   §5.6 里 sync 那个是同一类：真相在 React 之外时，往 React 里搬只会多一份要同步的状态）。
3. **`mounted` 标记必须有**：服务端渲染时不知道用户选了什么，首帧只能给占位值。
   组件在 mounted 之前不要渲染依赖主题的东西，否则图标会在 hydration 后跳一下。

三态 `system / light / dark`：`system` 时监听 `matchMedia` 的 change（系统切到深色要跟着变），
另外监听 `storage` 事件做跨标签页同步。切换按钮是**一个按钮循环**（不加下拉依赖），
图标显示当前模式、tooltip 说明点击后变成什么。

**`color-scheme` 要和 class 一起设**：它决定原生控件的颜色（滚动条、下拉框、日期选择器），
只切 class 的话深色界面上会留一条白滚动条。

**`.dark` 不覆盖 `--loom-*`（工件变量）**——工件是"内容"，长什么样由工件自己的主题决定，
不该被应用明暗牵着走。所以深色界面里工件预览仍是浅色卡片，这是有意的，不是漏改。

---

## 7. 硬规矩

1. **扩展只从 `@/lib/extensions` 导入**（循环依赖，见 §8.1）。
2. **新增扩展文件后，在 `src/extensions/index.ts` 加一行 import**，否则不会被加载。
3. **新增块必须给 `example` 与 `description`**，且 example 必须通过自己的 schema
   （`verify/prompt-engineering.ts` 会查）。两者都会被注入提示词——`description` 是
   组件清单那一行的全部内容，写"什么时候用它"，不要写"它是什么"。
4. **颜色只在 `tokens.ts` 改**（见 §6）。
5. **块的 schema 是唯一事实来源**，不要另写一份"给表单用的"字段定义——用 `zodToFields` 派生。
6. **流式渲染相关改动要验证增量解析**（`verify/blocks-parser-incremental.ts`）：块 id 必须跨帧稳定。
7. **不要往工作台加回编辑能力**。它是仓库，不是编辑器；"能编辑"的职责在对话里（任务 2 的既定结论）。
8. **首页文案只在 `src/content/landing.ts` 改**，不要在 `page.tsx` 里写死；数量不写进数据文件
   （从 `registryStats()` 实时读，否则加一个扩展就过期一次）。
9. **提交前**：`npx tsc --noEmit` + 相关 verify；涉及扩展加载的改动还要真起一次服务（见 §3）。
10. **服务端 QueryClient 必须每次请求新建**（`makeQueryClient()`），绝不用模块级单例（§5.5）。
11. **改了缓存里的数据结构就改 `CACHE_BUSTER`**（`src/lib/query-client.ts`）。
12. **失效缓存：凡是"挂载时初始化一次"的状态（对话消息）必须 `setQueryData` 写最新值**，
    不要用 `invalidateQueries`；每次渲染都读的列表可以 invalidate。删除一律 `removeQueries`（§5.5 / §5.6）。
13. **取数函数有两份**（客户端 fetch / 服务端查库），改消息结构时两处一起改。
14. **不需要每次都跑完整构建**，只有在必要的时候（新增扩展、新增块、新增页面）。
15. **不要把"产出整页"写回提示词主线**（§5.8）：整页提案那一节只在 `PAGE_INTENT` 命中时注入；
    组件清单按"索引行全给 + 签名按需"两级输出。改 `system-prompt.ts` / `block-examples.ts` /
    `block-catalog.ts` 后必须跑 `npx tsx verify/prompt-engineering.ts`。
16. **新增"会静默失败的路径"必须打事件**（§5.9）：凡是"失败了但用户只看到降级结果"的地方
    （解析失败、校验失败、预取没命中），都要 `logEvent` / `logEventOnce`。
    事件只记结构与原因，不记内容。改完跑 `npx tsx verify/observability.ts`。

---

## 8. 已经踩过的坑

**8.1 扩展入口的循环依赖（真实线上故障）**
`src/lib/extensions/index.ts` 是 barrel，曾经还 `export * from "./loader"`；而 `loader.ts` 顶层
`import "@/extensions"`（为了注册顺序）。扩展文件再 `import "@/lib/extensions"` 就成环，环回 loader 时
它还没求值完 → `registerPack === undefined`。
修法：barrel 只导出无副作用的 `types` / `registry`；框架内部用 `@/lib/extensions/loader`，扩展作者用
`@/lib/extensions`。`verify/packs.ts` 里加了三条守卫（含静态扫描 `src/extensions` 下禁止 import loader），
有人改回去会立刻红。详见 `docs/故障-扩展入口的循环依赖.md`。

**8.2 消息同步必须幂等**
消息按 id upsert 同步（不是 append）。否则重发、刷新、快速连发会产出重复消息或丢块索引。

**8.3 网关不认 `tools`**
部分 OpenAI-兼容网关收到 `tools` 字段直接 400。`/api/chat` 会在启动阶段去掉工具重试一次
（此时还没吐给前端一个字节）。不要只靠 `supportsTools` 标记去猜。

**8.4 排序里的 `indexOf` 返回 -1**
`artifact` 不在布局区块顺序表里，`indexOf` 得 -1，直接排序会因为它最小而**排到第一位**。
任何"按名单排序"的地方都要先处理 -1。

**8.5 `DATABASE_URL` 要放 `.env`，不能放 `.env.local`**
Prisma CLI 只读 `.env`，不读 `.env.local`——后者是 Next 的约定，Prisma 不认。放错地方的表现是：
`pnpm db:migrate` 报"环境变量找不到"，而 `pnpm dev` 却一切正常。同一个变量两边行为不一致，很查错方向。

`src/lib/db.ts` 在变量缺失时兜底成 `postgresql://postgres@localhost:5432/loom`（**不含密码**），
目的是让报错落在"认证失败"而不是"变量没配"上——后者会让人以为是代码有问题。
真正的凭据请在 `.env` 里配完整连接串。两个文件都在 `.gitignore` 里，不会进版本库。

**8.6 修改 `.next` 残留会骗过 tsc**
删掉页面后 `.next/types` 里还有旧的类型文件，`tsc --noEmit` 会报"找不到模块"。
`Remove-Item -Recurse .next` 后重新 build 即可。

**8.7 客户端缓存不更新 = 编辑看起来丢了（改成客户端取数后引入）**
保存成功但缓存里还是旧数据时，切走再切回会看到**编辑前**的内容。更麻烦的是：即使缓存过期后台
拉到了新数据，`ChatPanel` 已经挂载完毕，`useState` 不会再读——**显示不会自动修正**。所以保存
成功后必须 `setQueryData` 直接写（`use-conversation-sync`）。走 RSC 时每次切回都重新查库，没有
这个问题。详见 `docs/对话缓存方案.md` §13.6。

**8.8 `prefetchQuery` 在 5.105.0 已弃用**
`@tanstack/query-core@5.105.0` 把 `prefetchQuery` / `fetchQuery` 标了 `@deprecated`，替代是
`queryClient.query(options)`（要忽略错误就 `.catch(noop)`），下个大版本移除。语义等价，换一下即可
——IDE 会在调用处画删除线，但 `tsc` 不报错（它只是警告），容易漏掉。

**8.9 被 `key` 重挂的组件不要自己 fetch（侧边栏每次切换都 loading）**
切换对话时侧边栏闪一下"加载中"：它自己在 `useState` 里存列表、挂载时 fetch 一次，而它处在
`ChatPanel` 的 `key={conversationId}` 子树里——**每次切换对话都被重挂一次**，于是每次都
loading、每次都发两个请求。改成走 `useQuery` 缓存后，重挂直接命中，既不等也不请求（§5.6）。

这类问题的特征是：**只在切换 / 导航时出现，刷新时反而正常**——刷新走的是 SSR 预取，
跟重挂无关，所以刷新看着没事，很容易误判成"只是网络慢"。

---

## 9. 当前状态

路线文档五个核心任务**全部完成**：块可交互 + 回流、就地编辑回写、工具产出块、表格/表单块、
成功率工程 + 扩展包机制。工件工作台已降级为块的仓库。

**刻意不做**（有触发条件，别提前做，尤其"引用来源块"——没有检索时做引用等于教模型编出处）：
接真实数据源 / 可运行代码预览块 / 引用来源块 / 事件回传 `emit`（等第二个消费者）。
理由与触发条件见 `docs/未来可能的扩展（暂不做）.md`。

**对话缓存（2026-10-30）**：方案五步**全部实施完** —— 取数接口（复用现有 `GET /api/conversations/[id]`）、
客户端 `useQuery`、SSR 预取、IndexedDB 持久化、失效。消息现在走 Query 而不是 RSC props，改动这块
前先看 §5.5 与 `docs/对话缓存方案.md` §13。

**提示词回到对话本体（2026-10-31）**：`system-prompt.ts` 重写 —— 主线改成
**富渲染 / 富交互 / 可扩展对话**（新增"块是活的"一节、新增组件清单、示例全部来自 Registry），
**"生成整页"降级为按需**：只有用户输入命中 `PAGE_INTENT` 才注入那一节。
工具侧仍是全量注入（`listTools()` 不筛），触发条件到之前别加选择器。详见 §5.8 与
`docs/按需注入-提示词与工具.md`。

**组件签名获取策略（2026-11-01，Phase 0/1 已提交、Phase 2 已实施未提交）**：
组件清单的索引行永远全给，**props 签名分两级供给** —— 预取（正则 ∪ MiniSearch BM25）
命中才给；没命中的 kind **不许用**（Phase 0 的兜底条款，禁止凭名字猜 props）；
有工具时模型可自主 `describe_component` 取签名 → `emit_component` 产出（服务端 Zod 校验），
`MAX_TOOL_STEPS` 因此 3→4；没工具时降级 Markdown / 完整示例围栏。
组件那一节与 TOOL_FIRST 按 `ModelInfo.supportsTools` 分两版措辞。
改这块前先看 `docs/组件签名获取策略.md`。

---

## 10. 文档索引

| 文档 | 什么时候看 |
| --- | --- |
| `docs/项目运作机制与块渲染管线.md` | 想理解完整链路（输入 → 流 → 解析 → 渲染） |
| `docs/项目依赖图.md` | 想看模块依赖关系 |
| `docs/富交互与块能力扩展路线.md` | 想看五个任务的路线与设计取舍 |
| `docs/任务3-块由工具产出.md` | 改 / 加"AI 可调用工具"时 |
| `docs/任务5-成功率与扩展包.md` | 改提示词、示例、扩展包时 |
| `docs/块匹配与增量解析机制.md` / `流式渲染性能优化.md` | 动解析器或渲染性能时 |
| `docs/按需注入-提示词与工具.md` | 改系统提示词 / 块清单 / 工具清单，或问"按需注入怎么做的"时 |
| `docs/组件签名获取策略.md` | 动组件清单 / `describe_component` / `emit_component` / 签名预取时 |
| `docs/可观测性方案.md` | 动 `src/lib/observability.ts`、加日志事件、或问"要不要上 pino / OTel"时 |
| `docs/技术难点与踩坑记录.md` | 排查历史问题前先看 |
| `docs/对话缓存方案.md` | 动对话/消息缓存（§13 是五步实施记录，已全部完成）；§12 是 SQLite→PostgreSQL 迁移记录 |
| `docs/故障-扩展入口的循环依赖.md` | 扩展报 `undefined` 时 |
| `docs/AI如何决定渲染什么.md` | 模型视角：它只知道提示词里写的那点东西 |
| `docs/未来可能的扩展（暂不做）.md` | 有人提议做那四项时 |
| `PLAN.md` | 里程碑进度 |
