# UI 重设计与旧功能淘汰方案

> 状态：**已实施（P1–P7，2026-12-03）**。本文档是设计语言与批次执行的唯一依据；
> 实施记录回填在文末 §10。
>
> 一句话：以「织机」为统一母题做一次**允许大改**的 UI 重设计——
> 淘汰已半退役的工件整页线与 `/projects`，把首页叙事从「富渲染」换成
> 「知识编织」，应用内统一为织机壳 + 左轨导航，交互层收敛到 Radix。
> 功能边界只做减法（§2/§3），视觉与组件层全部重做。

---

## 0. 拍板决策（2026-12-03）

| 决策点 | 结论 |
| --- | --- |
| 淘汰范围 | 工件整页生成线 + `/projects` 三合一页；`/docs/seed` 保留；文档分享链路不动 |
| 组件层 | Radix + sonner 增量引入，样式只吃 tokens；cmdk 收尾做 |
| 视觉主题 | **双主题：素麻（浅）/ 夜织（深）**——暖亚麻纸感 + 靛蓝墨 + 金线；深靛夜织 + 发光金线 |
| 首页叙事 | **交互织机 Hero + 知识织锦**，替换 LiveDemo / 3D 展示（对话页的演示模式保留） |
| 动效预算 | **Canvas 2D + CSS**，零新依赖，`prefers-reduced-motion` 降级 |
| 应用壳 | **全站统一织机壳 + 左轨导航**；聊天侧栏并入同一织线语言 |
| 执行方式 | 确认项已一次性问完；此后按批次连续执行，每批 `tsc` + `verify` 后提交，不中断 |

---

## 1. 设计语言：织机（Loom）

### 1.1 概念叙事

产品三步（产生→沉淀→复用）与织造三步一一对应，视觉词汇也从织机里取：

| 产品 | 织造 | 视觉落点 |
| --- | --- | --- |
| 对话产生上下文 | **线**（纱线） | 流式输出 = 纬线织入；消息 = 一根根线 |
| 文档沉淀上下文 | **布**（织物） | 文档页 = 布面；卡片/面板带细微织纹 |
| 主题页 / 检索反哺 | **纹**（织出的花纹） | 知识图谱 = 织锦；主题页 = 纹样 |

### 1.2 视觉词汇（只此五件，全站复用）

1. **经线（warp）**：极淡的垂直细线，承担结构感——页面背景织机场、
   侧栏边缘、分节线。统一由 `.weave-field` / `--warp` token 提供。
2. **纬线（weft）**：内容横穿的隐喻——骨架屏、加载、流式进度都画成
   「一根线从左织到右」（替换现有的 shimmer / saving-bar 语义）。
3. **梭（shuttle）**：**金线强调色**，是唯一"会动"的品牌元素——
   左轨激活标记、进度、首页 Hero 的梭子、关键 hover 高光。
   规矩：**金线不承载正文**（只做描边/图形/装饰），对比度红线不适用但也不得滥用。
4. **织纹（cloth）**：面板/卡片上 1–2% 透明度的交叉纹理（`.cloth-surface`），
   只在卡片层级使用，背景不用。
5. **布边（selvedge）**：缝合线式的虚线边（`.selvedge`），用于重点面板、
   分享页、Hero 容器——「这块布是织出来的」。

### 1.3 配色：素麻 / 夜织

颜色仍**只**改 `src/lib/theme/tokens.ts`（`BRAND_HUE` = **30 赭金**；
2026-12-03 由 232 靛蓝校准转正——偏好里的赭金与织布配色更贴合，见 §10 P8），
两套表面气质重做：

| 变量 | 素麻（light） | 夜织（dark） |
| --- | --- | --- |
| `--background` | 暖亚麻 `40 33% 95%` | 暖黑 `30 16% 5%`（表面降饱和——背景不浓） |
| `--card` / `--popover` | `40 42% 97.5%` | `30 12% 10%` |
| `--foreground` | 暖墨 `30 22% 12%` | 暖米 `40 18% 92%` |
| `--muted-foreground` | `32 10% 41%`（AA ≥4.5 验证） | `38 10% 64%` |
| `--border` / `--input` | `35 16% 85%` | `30 14% 20%` |
| `--primary`（承载白字） | 赭金 `BRAND_HSL[600]`（H=30，L 37%，白字 5.22:1；链接压布面 4.74:1） | 同左 |
| `--brand`（标识/光晕） | `31 72% 44%`（vivid 更亮一档） | `BRAND_HSL[400]` = `31 70% 48%`（暗底提亮） |
| **`--thread`（织线，随色板旋转）** | `36 82% 40%` | `42 92% 62%` |
| **`--warp`（经线）** | `30 26% 78%` | `30 20% 24%` |
| `--chart-1..5` / `grid` / `axis` | 赭调暖灰阶（越深越突出） | 整体翻转（浅灰在前） |
| 功能色 | 红/绿/黄/信息金独立，不并入品牌 | 同左（各自调暗/提亮） |

- 新增 `--thread` / `--warp` / `--cloth-line` 三个 token，全部进 **tokens.ts**；
  纹理只能引用它们，禁止色值字面量（`verify/theme-tokens.test.ts` 继续守着）。
- 外观预设（`APPEARANCE_PALETTES`）跟随，默认「赭金」= 恒等变换；**换色板按名单旋转**
  （`LIGHT_ROTATE_VARS` / `DARK_ROTATE_VARS`）——赭金转正后品牌色相（30°）与布面
  （35–42°）撞在同一色相段，旧的 `isBlueFamily` 区间判定分不开"墨"与"布"，名单是
  唯一边界。素麻的布面不在浅色名单里 → 换色板只换"墨与线"，布面保持亚麻底色；
  夜织表面在深色名单里 → 随色板换温，另压一档饱和（`SURFACE_SAT_DAMP`）。
- 对比度红线保持：白字 on `--primary` ≥ 4.5:1、白字 on `--brand` ≥ 3:1，
  由 `verify/appearance.test.ts` 逐色板断言（改色后逐条重新核数）。

### 1.4 字体与排版

- `next/font/local` 自托管 **Inter Variable（latin subset）** → `--font-sans`，
  `display: swap`、构建期零联网；中文系统栈补全：
  `Inter → PingFang SC → Microsoft YaHei → Noto Sans SC → system-ui`。
  中文不引 webfont（体积）。
- 标题 = Inter 加粗 + 紧字距（`-0.02em`），不引第二套字体；
  大标题用「字号差 + 字距 + 金线眉题」制造层次。
- 字号阶梯收编：`text-3xs`(10) 仅角标/轴、`text-2xs`(11) 辅助信息、
  `text-xs`(12) caption、`text-sm`(14) 正文与控件；新代码禁用 `text-[Npx]`。
  机械替换：`text-[11px]`→`text-2xs`（155 处）、`text-[10px]`→`text-3xs`（83 处）、
  `text-[13px]`→`text-sm`（2 处）。
- 圆角语义：控件 10（`md`）/ 卡片面板 12（`lg`=`xl`，统一写 `xl`）/
  浮层 16（`2xl`）/ 胶囊 `full`；新组件照此，不搞全库批量。

### 1.5 动效系统（Canvas 2D + CSS）

- 时长/缓动 token 进 `tailwind.config.ts`：`ease-weave: cubic-bezier(0.22,1,0.36,1)`，
  常用 120 / 180 / 280 / 420ms 四档。
- 关键帧（globals.css，全部走 token 颜色）：
  - `weft-in`：横向线扫入（骨架、列表进入）；
  - `shuttle-sweep`：金线梭子往返（进度、Hero）；
  - `thread-draw`：SVG stroke 描线（织锦连线、下划线）；
  - `stitch-pop`：小元素"缝"入（徽章、激活点）。
- **纪律**：所有动画必须进 `prefers-reduced-motion: reduce` 的关闭清单；
  canvas 组件在页面不可见（IntersectionObserver）与 `document.hidden` 时暂停 rAF。

### 1.6 统一管理（四层）

```
tokens.ts（颜色/纹理/动效变量的唯一来源）
  ↑
components/ui/*（Radix 原语包装：菜单/浮层/对话框/确认/提示/命令面板）
  ↑
components/brand/*（织机视觉件：ThreadDivider / WarpBackdrop / ShuttleMark / LoomHero…）
  ↑
docs 本文档 + AGENTS 硬规矩（新交互件禁止手写浮层；新颜色只进 tokens）
```

---

## 2. 淘汰线一：工件整页生成线

### 2.1 现状：已「半退役」

`verify/artifact-retire.test.ts` 锁定的上一轮（期⑤）成果：转工件/整条转工件/提升为工件入口已退役
（补位「存为文档」）；`createAndSave` 与 `POST /api/artifacts` 已退役；存量有
`POST /api/artifacts/[id]/to-document` 迁移通道（事务内转换 + 删除）。

### 2.2 拆除清单

**A. 整文件删除**

| 路径 |
| --- |
| `src/app/workspace/[id]/page.tsx`（整目录） |
| `src/components/workspace/WorkspaceShell.tsx`、`PublishControl.tsx` |
| `src/components/projects/ArtifactGrid.tsx`、`DeleteButton.tsx` |
| `src/components/share/SharedArtifact.tsx` |
| `src/components/render/ArtifactBlock.tsx` |
| `src/lib/artifacts/{store,themes,types,normalize}.ts`（`serialize.ts` **保留**给退役脚本与测试） |
| `src/lib/queries/artifacts.ts` |
| `src/app/api/artifacts/**`（3 条 route）、`src/app/api/publish/**`（2 条 route，工件专用） |

**B. 引用处修改**

| 位置 | 改动 |
| --- | --- |
| `src/app/p/[shareId]/page.tsx` | 删 Snapshot 查询与工件渲染分支（:31-49 / :65-70 / :119-171）；文档分支原样保留，`FrozenPrefsSync` 只留一处 |
| `SidebarContent.tsx` | 删「最近工件」区块、`RECENT_ARTIFACT_LIMIT`、`useArtifacts`；NAV_ITEMS 见 §3 |
| `lib/db-mappers.ts` | 删 `toArtifact` / `artifactWriteData` / `parseBlockNodes` |
| 块运行时 | `blocks-schema.ts:217-225`、`blocks-parser.ts:29`、`builtin-blocks.ts:273-316`、`block-catalog.ts:84-93` 的 `"artifact"`、`block-patch.ts:121`、`chunker.ts:130-138`（只删 artifact 分支）、`BlockScheduler.tsx:64`、`render/index.ts:9`、`BlockPending.tsx:17`、`DegradedBlock.tsx:22` |
| 提示词 | 删「第八节 整页提案」（`system-prompt.ts:387-390` / `:420-436`）与 `artifact` 示例；`block-examples.ts` 删 `PAGE_INTENT` 骨架注入（保留页面积木意图正则，服务 `component` 签名） |
| landing（P5 前先做保绿改动） | `content/landing.ts` 删 /projects 链接与 artifact 展示卡；`content/demo-script.ts` 删 §④；`LiveDemo.tsx` 删 artifact 分支 |
| 其他 | `settings/page.tsx:35` back 回落改 `/`；`ChatPanel.tsx:613-618` 改指 `/docs`；注释/metadata 顺手清理 |

**C. 明确保留**：`FieldControl.tsx`（块编辑表单在用）、`components/blocks/*`（layout 区块同时是
`component` 的 blockKind）、`SharedDoc` / `DocSnapshot` 分享链路、`Artifact` / `Snapshot` 两张表（数据不动）。

### 2.3 存量迁移：`scripts/retire-artifacts.ts`

- 读 `Artifact` → `serializeArtifactToMarkdown` → 建 `Document`（事务内建稿 + 删工件，
  与 `to-document` 端点同语义）；同时 `snapshotDocument(..., "转自工件")` + `scheduleSemantics`；
- `--dry-run` 先打印清单；默认先把全部工件导出成 `data/artifacts-backup-<ts>.json`（可回放）；
- 幂等：删完重跑为空集；支持 `--user <email>`。
- `serialize.ts` 保留在 `lib/artifacts/` 并注明「仅退役迁移使用」；
  `verify/artifact-retire.test.ts` 由 `verify/retire-artifacts.test.ts` 取代（序列化桥 5 条断言 + 脚本接线静态断言）。

### 2.4 明示取舍

- 历史消息中的 ` ```artifact ` 围栏在 kind 注销后按坏围栏降级为**源码文本**（与解析器统一降级一致）；
- 已发布工件的旧分享链接随 Snapshot 级联删除而 404（已退役入口的代价）；
- DB 表与备份 JSON 保留，可人工回放。

### 2.5 测试更新

删 `artifact-retire.test.ts`；更新 `prompt-engineering`（artifact 断言）、`landing`、
`table-form-blocks`、`snapshot-prefs`（publish 路由断言删、「两条分支」改单分支）、
`auth-guard`（白名单与 ownership 抽查去工件条目）；全量 `pnpm verify` 兜底。

---

## 3. 淘汰线二：`/projects`

- 删除 `src/app/projects/**`；入口改链：`landing.ts:122/:257`、`SidebarContent.tsx:47`、
  `ChatPanel.tsx:613-618`（→ `/docs`）、`settings/page.tsx:35`（back 回落 `/`）、`DocList.tsx` 注释。
- 导航收敛：对话（/c/new）· 文档（/docs，含 /docs/graph）· 任务台（/tasks）·
  扩展（/settings/extensions）· 设置；「我的东西」由 `/docs` 与对话侧栏承担。

---

## 4. 应用壳：织机壳 + 左轨导航

### 4.1 结构

```
┌─┬──────────────────────────────┐
│轨│ 页面内容（AppHeader + main） │    桌面：左轨 56px 常驻（可展开）
│ │                              │    移动：轨收起，顶栏汉堡 → 抽屉
└─┴──────────────────────────────┘
```

- `components/layout/AppShell.tsx`：左轨 + 移动端抽屉 + 内容区；服务端渲染外壳、
  客户端只负责抽屉开合（沿用 ChatSidebar 的移动抽屉先例）。
- 左轨内容（自上而下）：Logo → 新对话 / 文档 / 图谱 / 任务台 / 扩展 →
  底部：⌘K、主题切换、设置、用户。激活项 = 金线梭标（`ShuttleMark`）+ 背景织纹。
- 聊天页：左轨 + 会话栏（现 `ChatSidebar`/`SidebarContent` 改造为第二列，
  织线样式统一、去掉与左轨重复的 NAV_ITEMS）；`/c/*` 仍保留 `key` 只包 `ChatStream` 的规矩。
- 文档/任务/设置/图谱：外包 `AppShell`，`AppHeader` 保留为内容区顶栏（改动最小）。
- 分享页 / 登录页 / 首页：不套壳（专用壳）。

### 4.2 硬约束

- 不改 `queryKey` / 缓存 / 取数逻辑；壳只动布局与样式；
- `ChatPanel` 的三层结构（Panel / Inner / Stream）与重挂纪律不变；
- 移动端遵守既有约定（旋转布局、抽屉可滚动、`100dvh` 用法现查现改）。

---

## 5. 首页：交互织机 + 知识织锦

### 5.1 新结构

1. **Hero — LoomHero（canvas）**：满幅织机场。经纬线静态铺底，金色梭子沿纬线往复；
   指针进入时附近的线被"拨动"（正弦扰动 + 回弹），梭子把一条条"对话线"
   织成一块渐显的布面纹理。底部一行眉题：「对话 · 文档 · 主题页 —— 一匹织出来的知识」。
2. **三步主线**（产生→沉淀→复用）：用 `ThreadDivider` 串联三节；
   每节一块"会织的"示意（CSS/SVG：线 → 布 → 纹），文案从 `content/landing.ts` 重写。
3. **知识织锦（KnowledgeWeave，canvas）**：演示数据画出文档/主题节点与连线；
   hover 节点时它的经纬线亮起、其余变暗——「相关文档不是列表，是布面上连着的线」。
4. **Agent 一节**：任务台/提案/签收用织机语言重述（"织工替你理线"），数据从注册表/常量取，不写死数量。
5. **Registry 栏**（保留实时数字）→ CTA → Footer。

### 5.2 技术规格

- `components/landing/LoomHero.tsx` / `KnowledgeWeave.tsx`：canvas 2D，
  DPR 缩放、ResizeObserver、`IntersectionObserver` + `document.hidden` 暂停、
  `prefers-reduced-motion` 静态帧；颜色 `getComputedStyle` 读 token，主题切换时重取
  （MutationObserver 监听 `documentElement.class`）。
- 删除 landing 对 `LiveDemo` / `Scene3dShowcase` / `LiveBlockCard` 的使用与文件；
  **`content/demo-script.ts` 保留**（对话页演示 Provider 仍用），只删 §④ 工件段。
- `verify/landing.test.ts` 重写：站内链接、文案非空、注册表数字实时取、无 artifact 引用。

---

## 6. 组件层：Radix + sonner（+ cmdk 收尾）

### 6.1 原则

原语无样式 → `components/ui/*` 包装只吃 tokens；只替换「浮层与键盘」类交互件；
行为等价、单组件粒度提交；不引入 shadcn 默认色板。

### 6.2 依赖与映射

- 一批：`@radix-ui/react-dropdown-menu`、`react-popover`、`react-dialog`、
  `react-alert-dialog`、`sonner`；
  二批：`@radix-ui/react-select`（React-select 未采用：Radix 同族、样式与菜单一致）、
  `react-tooltip` / `react-tabs` **未采用**——盘点后没有自定义 tooltip 层与 tab 交互
  （全是 `title=` 属性），按"不提前做"原则跳过；收尾：`cmdk`。
- 替换清单（盘点已核）：菜单类 `UserMenu` / `ModelSwitcher` / `DocMoreMenu` / `DocShare` /
  `InsertBlockMenu` / 会话行操作；浮层类 `QuickCommentPopover` / `ActivityBell` / `AskPanel` /
  `WikiInjectBanner` / `MascotDock` 气泡；对话框类 `DocHistory` / `ChatSidebar` /
  `ChatDocSidebar` / `WhiteboardOverlay` / `InlineImage` 灯箱 / `WikiImport`；select 类
  `DocTeamShare` / `DocRowActions` / `DocSemanticsPanel`（+ 块编辑面板 `FieldControl` 的 enum）；
  原生 `confirm()` 全清（AlertDialog）；`DocEditor` 撤销 toast → sonner action。
- **实施时的三点收窄**（2026-12-03，两批都落完后回填）：
  ① `AskPanel` / `QuickCommentPopover` / `WikiInjectBanner` / `MascotDock` 气泡
  **不是 portal 浮层**——它们是随内容滚动的内联锚定面板/手风琴，换成 Radix 会破坏
  锚定几何，且各自的 Esc / 外点逻辑已等价，故保留；`DocEditor` 的 5 秒撤销 toast
  已在编辑器升级（P0）中退役为真撤销栈，无需转换。
  ② `ChatSidebar` / `ChatDocSidebar` 移动抽屉与 `WhiteboardOverlay` 留给 P4
  "聊天侧栏改造"一起做（抽屉要随左轨重画；画板壳的覆盖层按钮契约被
  `whiteboard-overlay.ui.test.tsx` 锁定，且焦点陷阱会与 Excalidraw 抢焦点）。
  ③ 灯箱滚动锁改由 react-remove-scroll 的 `data-scroll-locked` 表达，
  `doc-images.ui.test` 相应改断言（Esc 同理改在 document 上派发）。
- ⌘K（cmdk）：静态导航 + 文档标题搜索（拉 `/api/documents` 本地过滤）+ 常用动作；
  全文检索不做（复用 `/docs` 服务端检索）。

### 6.3 验收

每批：`tsc` + `pnpm verify` + `theme-tokens`/`appearance` 回归 + 键盘清单
（Esc / 外点 / Tab / 方向键 / 焦点归还 / 移动端滚动锁）。

---

## 7. 实施批次与提交点

| 批次 | 内容 | 提交 |
| --- | --- | --- |
| **P1 淘汰** | 退役脚本（dry-run）→ 拆工件线 → 删 /projects 改链 → 测试更新 | `refactor: 淘汰工件整页线与 /projects` |
| **P2 设计基础** | tokens v2（素麻/夜织 + 金线/经线）、字体、动效 token、brand 视觉件、globals 纹理工具 | `feat(ui): 织机设计基础` |
| **P3 交互原语** | Radix 菜单/浮层/对话框/确认 + sonner（分两小批） | `feat(ui): 交互原语收敛（一/二）` |
| **P4 应用壳** | AppShell + 左轨 + 各页接入 + 聊天侧栏改造 | `feat(ui): 织机壳与左轨导航` |
| **P5 首页** | LoomHero + 知识织锦 + 新文案 + 删旧展示 | `feat(ui): 首页重做——交互织机与知识织锦` |
| **P6 精修** | 字号机械替换、圆角归一、逐页视觉收口 | `style(ui): 字号与圆角收编` |
| **P7 收尾** | cmdk、全量回归、AGENTS/文档回填 | `feat(ui): ⌘K 与收尾` |
| **P8 配色校准** | 赭金转正为默认色板、旋转判定改名单、夜织表面降饱和、鲁姆丝线补偿、落地页背景减淡 | `style(ui): 赭金转正` |

每批先 `npx tsc --noEmit` + 相关 `pnpm verify`，通过即提交；批内不中断。

---

## 8. 风险与回滚

| 风险 | 应对 |
| --- | --- |
| 历史 artifact 围栏退化 | 已明示接受；revert P1 即恢复 |
| 存量迁移出错 | 备份 JSON + 事务逐件；先 dry-run |
| 双主题对比度掉线 | `appearance.test.ts` 逐条断言；改色后重算灰阶 |
| 壳改版破坏聊天重挂/滚动 | 壳不动 `ChatStream` 的 key 边界与取数；逐页目检 |
| Canvas 性能 | 2D + DPR 上限 2 + 离屏暂停 + reduced-motion 静态帧 |
| Radix 焦点回归 | 单组件提交 + 键盘清单，问题文件单独 revert |

---

## 9. 验收清单

- 功能：`/`、`/c/new`、`/docs`、`/docs/<id>`、`/docs/graph`、`/tasks`、`/settings`、
  `/p/<docShare>`、`/login` 全部可用；`/workspace/*`、`/projects` 404；
- 回归：`npx tsc --noEmit`、`pnpm verify` 全绿（含 theme/appearance/landing 重写）；
- 视觉：两套主题各走一遍首页/对话/文档/任务；键盘走一遍菜单与对话框；
  移动宽度 375px 走一遍左轨抽屉；
- 文案：landing 无「工件/富渲染/整页」旧叙事残留。

---

## 10. 实施记录（回填）

- **P1**（618e781）：工件整页线拆除 + `/projects` 改链删除；退役脚本 dry-run 先行，
  测试同步更新。
- **P2**（d810028）：tokens v2（靛蓝 232 / 素麻 / 夜织 / 金线经线）+ 自托管 Inter +
  品牌件 + globals 纹理工具类；`theme-tokens` / `appearance` 断言先行。
- **P3**（fbd016b + 155a8bb）：Radix 菜单/浮层/对话框/确认/Select + sonner。偏差见 §6.2
  三点收窄（内联锚定面板保留、抽屉留给 P4、灯箱滚动锁断言改 `data-scroll-locked`）。
  测试从 1150 → 1154（select 相关无新增断言，灯箱断言改写）。
- **P4**（本批）：`AppShell`（客户端壳：`h-dvh` + 内容列独立滚动 + <lg 左轨抽屉走
  Radix Dialog）+ `Rail`（对话/文档/图谱/任务台/扩展 + 底部设置与用户区，激活态左缘
  金线）+ `RailMenuButton`（页面头部入口）。各页接入：`/c/*`（ChatPanel `h-screen`→
  `h-full`）、`/docs`、`/docs/[id]`、`/docs/graph`（WikiGraph 同改）、`/docs/seed/*`、
  `/tasks`、`/settings*`；landing / `/p/*` / `/login` 不包壳。用户区从 AppHeader 右槽
  与 ChatPanel 顶栏迁入左轨底部（P2 期定的"用户区固定右槽"契约随壳收敛，回归断言
  同步改写）。聊天侧栏改造：`SidebarContent` 删跨页导航（由左轨承担）；
  `ChatSidebar` / `ChatDocSidebar` 移动抽屉换 Radix Dialog（焦点陷阱 / Esc / 外点 /
  滚动锁由原语提供，手写进退场与 Esc 监听删除）。`ChatStream` key 边界与取数逻辑
  未动。测试计数不变（1154）。
- **P5**（本批）：首页重做。新增 `LoomHero`（Canvas 2D 交互织机：经线随指针拨动、
  当前行金梭往返、布面渐隐）与 `KnowledgeWeave`（知识织锦演示图：引用实线 / 标签虚线 /
  相似点线，悬停点亮邻接；节点与边从 `landing.weave` 数据驱动）两块画布，均按
  WikiGraph 纪律实现（运行时读 CSS 变量、主题翻转重绘、DPR≤2、IO 暂停、
  reduced-motion 只画静态帧）。`content/landing.ts` 叙事改为「织机」并补齐织锦图数据；
  `app/page.tsx` 重排：hero + 三步工序 + 织锦 + Agent + 注册表 + CTA。
  退役 `LiveDemo` / `Scene3dShowcase` / `LiveBlockCard` / `use-demo-stream`；
  `demo-script.ts` 删首页回放专用导出（对话页演示 Provider 的剧本保留）。
  `verify/landing.test.ts` 重写为 13 条：织锦图自洽（id 唯一 / 边端点存在 / 无孤点）、
  文案非空、站内链接、数字不写死、旧组件不得复活、演示剧本无 artifact 围栏。
  测试 1154 → 1160。
- **P6**（本批）：字号阶梯机械收编 214 处（`text-[11px]`→`text-2xs`、
  `text-[10px]`→`text-3xs`、`text-[13px]`→`text-sm`，另有两个漏网值
  `text-[9px]`→`text-3xs`、`text-[15px]`→`text-sm`；`text-[0.9em]` 是相对字号，保留）。
  圆角语义核对无批量改动：`--radius=0.75rem` 已使 md=10 / lg=xl=12 / 2xl=16 成立，
  全库无 `rounded-[…]` 任意值。控件底色收口（§1.3 语义）：登录提交、种子页 CTA、
  分享页浮动 CTA、鲁姆开关、未读徽标/未读点从 `--brand` 改回 `--primary`
  （brand 只留标识性位置）。`theme-tokens.test.ts` 新增 4 条守卫：阶梯类定义、
  `--radius` 基准、src 全量扫描禁用 `text-[Npx]` 与 `rounded-[…]`。
  测试 1160 → 1164。
- **P7**（本批）：⌘K 命令面板（cmdk 1.1.1）+ 收尾。`components/ui/command.tsx`
  是 cmdk 的样式包装（只吃 tokens）；`layout/CommandPalette.tsx` 三组内容：
  静态导航（与左轨同源 7 个目的地）、文档标题搜索（打开时拉一次 `/api/documents`
  本地过滤，全文检索留在 `/docs`）、动作（明暗三态循环）。AppShell 绑
  ⌘K / Ctrl+K（`preventDefault` 挡浏览器默认），桌面左轨与移动抽屉都加入口按钮
  （折叠态是放大镜图标，展开态「搜索」）。新增 `verify/command-palette.test.ts`
  8 条接线断言（依赖存在 / 面板挂载 / 快捷键 / 两处入口 / 取数 / 导航同源 / 跳转 /
  三态循环）。AGENTS 回填：§2 技术栈补 Radix+cmdk、§4 目录树对齐退役后的真实结构
  （删 workspace/[id]、projects/，加 layout/brand/ui/landing/wiki）、§5 工件线退役口径、
  §6 补字号阶梯与圆角语义、§9 状态、§10 索引。全量回归 58 文件 / 1172 条绿，
  `pnpm build` 通过，生产冒烟（landing 200 / login 200 / docs 307→登录 / 日志 0 错误）。
  测试 1164 → 1172。
- **P8**（本批）：配色校准——赭金转正。用户拍板"把偏好中心的赭金设为默认主题色，
  但背景不要那么浓"。`BRAND_HUE` 232 → 30、色阶重排（600 = `30 64% 37%`：白字
  5.22:1、链接压素麻 4.74:1；vivid = `31 72% 44%`；深色品牌档 400 = `31 70% 48%`，
  白字 3.16:1——三处都是被对比度倒推出来的）。默认色板 `ochre`（恒等变换），靛蓝
  232 退回为可选预设，六预设数量不变。**旋转判定从色相区间改名单**：赭金与布面
  同属暖段（30° vs 35–42°），旧 `isBlueFamily` 分不开"墨"与"布"，改为显式
  `LIGHT_ROTATE_VARS` / `DARK_ROTATE_VARS` + `SURFACE_VARS` 阻尼——语义与旧实现
  逐项对齐（素麻布面不换、夜织表面换温、金线恒不旋转）。夜织表面重写为低饱和
  暖黑（背景 S16 / 卡片 S12，靛蓝时代是 28–40）——"背景不要那么浓"的落点。
  连带改动：鲁姆 `ART_SILK_HUE 222` 的默认补偿由 +10° 变 −192°（MascotDock 在
  偏好未 hydrate 时也按 `DEFAULT_PALETTE_ID` 换装，不再留"原生蓝"）；favicon
  `icon.svg` 换 `#9B5E22`；落地页 `.cosmic-field` 各层 alpha 减淡（星点
  0.35/0.22→0.26/0.16、星云 0.16/0.12→0.10/0.08、网格 0.07→0.05——金比蓝亮，
  同 alpha 观感更重）。六预设对比度全过红线（600 ≥ 5.22 / brand ≥ 3.03）。
  顺带修一条被旧底色掩盖的测试：voxel AO 断言从"全局最小通道 vs 红通道"改为
  逐通道两档判定（暖金下红不再是最小通道，旧写法误报）。回归 58 文件 / 1172 条
  绿（mascot 断言按新色值改写，数量不变），`pnpm build` + 生产冒烟通过。

> 2026-12-21 追加：公网部署后用户拍板**默认外观改玄墨**——`DEFAULT_PALETTE_ID = "graphite"`，
> 赭金退回恒等基表（`BASE_PALETTE_ID`，appearanceCss = null）；匿名页与无偏好用户 SSR/客户端
> 均注入玄墨覆写（`resolveAppearanceCss`），基表手调值与对比度红线不变。
