# Three.js 三维能力方案（方案设计，未实施）

> 记录日期：2026-11-06
> 状态：**纯方案，未写一行代码、未装任何依赖**。本文回答三个问题：做什么、为什么这么做、要用哪些开源库。
> 实施时任何"当时想清楚了"的取舍都应回填到本文对应小节。

---

## 零、定位与判定标准

Loom 已有的富渲染全是 2D（手写 SVG 图表、画布 ops、markdown）。三维是空白，但**不是为了炫技而加**，沿用既有判定标准：

> 一个功能，要么增强"对话里的块"，要么不做。

**唯一方案：`scene3d` 声明式场景块**——AI 输出围栏 JSON，对话里直接渲染可旋转缩放的 3D 场景；同一块随「存为文档」进入文档体系，成为可精修、可检索、可分享的三维内容（结合方式见第三节，这是本方案的第二落点）。

曾有另外两个候选（知识星系 3D 浏览视图、glTF 模型查看器块），因场景较窄 / 基建较重暂被裁掉，若将来重启再另行立文。

---

## 一、技术选型与共同基建

### 1.1 选型

| 库 | 版本线 | 用途 | 选它的理由 |
|---|---|---|---|
| `three` | 装当时的最新稳定 | WebGL 引擎本体 | 事实标准 |
| `@react-three/fiber` | **v9** | React 渲染器 | v9 才支持 **React 19**（项目是 React 19，低版本装不上）；声明式写场景，与项目"组件即渲染器"的风格一致 |
| `@react-three/drei` | 与 fiber v9 配套的版本线 | OrbitControls 等常用件 | 免去手写相机控制样板 |

**不选**的东西：

- `@react-three/postprocessing` 等：氛围向，与项目克制的视觉风格冲突，不做。
- `tween.js` / gsap：动画需求（自旋、浮动）用 fiber 的 `useFrame` 手写几行即可，不引库。
- babylon.js：更重，React 生态整合不如 R3F。

### 1.2 加载策略（硬规矩级）

项目刻意的"零重型依赖"风格不能被打破，三条规矩：

1. **three 只允许出现在动态导入的边界之后**。任何渲染器组件必须经 `next/dynamic` 加载，且宿主组件是客户端组件（Next 15 App Router 里 `ssr: false` 的 `dynamic()` 不允许写在服务端组件中）。这样 three 进独立 chunk，不点开 3D 块就永远不下载。
2. **对话首屏与文档首屏体积零增量**。`blocks-schema.ts` 只加 Zod schema（Zod 本来就有，无体积代价）；`BlockSpec.render` 返回的组件内部再做 `dynamic()`，`loading` 态给占位卡片（骨架 + "加载三维场景…"）。
3. **WebGL 不可用要降级，不报错**。检测 `WebGLRenderingContext` 创建失败 / 探测失败时，渲染降级卡片（说明文字 + payload 的文字摘要）。哲学与 `blocks-parser` 一致：**静默路径必须可感知**，走 `logEvent`。

### 1.3 颜色与主题

- 颜色唯一来源仍是 `src/lib/theme/tokens.ts`（§6 硬规矩对 WebGL 同样成立）。
- **但 CSS 变量进不了 WebGL uniform**——three 的材质颜色需要 hex/数值。参照 ChartBlock 已有的双轨做法：场景的默认材质色 / 背景色从 `BRAND_HEX` / `NEUTRAL_HEX` 取（这些本来就是"喂不进 CSS 变量的位置"的出口），并**跟随明暗模式切换**（`useTheme` 变化时重建材质色，或干脆让场景背景透明 `alpha: true`，底色交给卡片 CSS，明暗自适应自动解决——**推荐透明底**，还省一份背景同步逻辑）。
- `verify/theme-tokens.test.ts` 有"渲染器无硬编码色值"的守卫思路，scene3d 渲染器若被收进检查范围，颜色必须从 tokens 模块导入。

### 1.4 可观测性

新增"会静默失败的路径"必须有事件（AGENTS §5.9 / 硬规矩 12），改动后跑 `verify/observability.test.ts`：

| 事件 | 回答什么 |
|---|---|
| `scene3d.invalid` | 围栏 schema 校验失败（带 reason + issues；用 `logEventOnce`，流式中会反复解析） |
| `scene3d.render` | ok / webgl_unsupported / chunk_error 三种结果 |

### 1.5 回归测试

新增 `verify/scene3d-blocks.test.ts`（进 `pnpm verify`）：

- example 必须通过自己的 schema（对齐 `prompt-engineering` 的要求）；
- 各原语 payload 的合法 / 非法样例；
- 意图关键词命中逻辑（见 2.4）；
- 文档侧行为（见第三节：插入骨架、导出逐字相等、坏围栏保留）。

---

## 二、`scene3d` 声明式场景块

### 2.1 是什么

用户问"演示一下二面角"、"画个 DNA 双螺旋"、"三角函数曲面长什么样"，AI 输出：

````
```scene3d
{ "kind": "scene3d", "id": "…", "camera": {…}, "lights": […], "objects": [ … ] }
```
````

对话流里照常出现，渲染成**可拖拽旋转缩放**的 3D 画布，与 chart / canvas 块同级。

### 2.2 协议设计原则（最关键的决策）

**AI 只声明，不写代码。** payload 是有限原语的组合：几何体枚举（box / sphere / cylinder / torus / cone / plane / tube / knot 等）+ 材质参数（color / roughness / metalness / opacity / wireframe）+ 变换（position / rotation / scale）+ 少数内置动画（spin / float / orbit）+ 相机与灯光。

理由：这正是 `docs/01-渲染与块管线/富交互与块能力扩展路线.md` 盘点过的老教训——"内容全靠 LLM 手搓"是可靠性问题的根因。**绝不能**做成"AI 写一段 JS 场景代码然后 eval"：Zod 校验不了代码、出错了没法降级、也没法长出编辑表单。有限原语换个说法就是**给模型一张它确定认识的词汇表**。

数组加 **数量上限**（如 objects ≤ 64）：既防失控输出，也防移动端渲染压力。

### 2.3 四处对齐（新增块的固定动作）

新增块 = union 成员 + renderer + BlockSpec + parser 准入**四处**对齐（`blocks-schema.ts` 头注释写明的协议稳定方式）：

1. `src/lib/chat/blocks-schema.ts`：新增 `Scene3dPayloadSchema` + `Scene3dBlockSchema`（discriminated union 新成员）。schema 是唯一事实来源，后续编辑表单（`zodToFields`）和提示词示例都从它派生。
2. `src/components/render/Scene3dBlock.tsx`：渲染器宿主（客户端组件），内部 `dynamic(() => import("./scene3d/SceneCanvas"))`；`scene3d/` 子目录装真正的 R3F 代码（Canvas、原语映射表、动画）。
3. `src/lib/chat/builtin-blocks.ts`：注册 BlockSpec，**example 必须给且必须过 schema**（硬规矩 2，`verify/prompt-engineering` 会查）。
4. `src/lib/chat/blocks-parser.ts` 的 `SUPPORTED_KINDS`：围栏准入清单（独立硬编码，schema 层过了围栏也会退化成源码文本——实施时被文档侧回归抓到，见 3.7）。

**内置 vs 扩展包的选择**：放 `builtin-blocks.ts`（内置），而不是 `src/extensions/blocks/`。理由：scene3d 是平台能力而非可选扩展，内置才能保证"装了就能用"；three 的体积问题已由 1.2 的懒加载解决，注册表里多一个 spec 只有几百字节。若将来出现"重度 3D 扩展包"需求，再走 `registerPack` + 能力门禁不迟。

### 2.4 提示词接入（三道闸门对齐 AGENTS §5.8）

- **L0**：内置块不走 pack 门禁，无影响。
- **L1**：与工具无关，无影响。
- **L2 按需注入**：
  - `INTENT_RULES`（`block-examples.ts`）加 3D 意图词：三维 / 3d / 立体 / 旋转 / 几何体 / 分子 / 结构 / 模型 / 双螺旋 / 曲面 等（最终以 BM25 + 实测调参）。
  - **`pickFenceKinds` 的保底不加入 `scene3d`**：保底清单（`table` + `chart`）是"什么输入都该会的最小集"，重依赖块不该默认教——命中意图才注入围栏示例。
  - `block-catalog` 索引行自动从注册表带出，`description` 写"什么时候用"（要写"需要展示三维结构、几何关系、可旋转模型时"，不写"它是什么"）。
- 改动后必跑 `npx vitest run verify/prompt-engineering.test.ts`（硬规矩 11）。

### 2.5 交互（对齐"富交互"而非"富渲染"）

- **基础**：OrbitControls（拖拽旋转 / 滚轮缩放），autoRotate 可由 payload 控制。
- **回流**：沿用 `useBlockContext().ask()` 的既有通路——点击场景中对象 → 以用户身份发起追问（文案带上对象名称与参数，如"为什么第三个球体是红色的？它代表什么？"）。这复用图表"点击数据点追问"已验证的模式，实现成本一个 onClick。
- **就地编辑分两步**（详见 3.4）：P0 只暴露 payload 顶层简单字段（caption、autoRotate、背景）进 `zodToFields` 表单，per-object 嵌套编辑等真实使用反馈后再定形态。

### 2.6 验收清单

- [ ] `npx tsc --noEmit` + `pnpm verify` 全绿（含新增 verify 文件）
- [ ] 主 bundle（对话首屏 chunk）体积不涨，three 出现在按需 chunk 里
- [ ] WebGL 禁用（可用 Chrome 强制关闭验证）时降级卡片出现，`scene3d.render` 事件打出
- [ ] 明暗两套模式下场景可见性正常（透明底 + tokens 取色）
- [ ] 第三节文档侧验收项全部通过
- [ ] 真起一次服务验证（AGENTS §3：打包通过 ≠ 运行时对）

---

## 三、与文档系统的结合（scene3d 的第二落点）

文档 = 会话定稿出来的稿子（markdown 原文，块是派生索引，见 `docs/03-文档系统与协作/文档系统方案.md`）。scene3d 是围栏块，**天生就能走完文档的每一条既有通路**——这正是选"块"而不是"独立 3D 页面"作为载体的核心理由。逐通路过一遍：

### 3.1 定稿：零成本进入文档

「存为文档」→ `compose.ts` 的规矩是**原文原样搬、不清洗**：scene3d 围栏连同 JSON 原样进入 `content`，文档页按围栏 kind 重渲染即得同一场景。三条既有保证直接受益：

- **坏围栏原样保留**：模型写坏的 scene3d JSON 进文档后退化成源码文本，与 `blocks-parser` 的降级一致，不需要文档侧做任何特判；
- **带提问转义围栏**：用户提问里贴的 ` ```scene3d ` 会被 `escapeFences()` 转义，不会误渲染；
- **定稿即断开**：payload 是自包含的声明式 JSON，**没有外部资源引用**——这正是 2.2 坚持"AI 只声明、不写代码、不引外链"在文档侧的回报：源消息之后被编辑、删除，文档里的场景照常渲染（对比 model3d 那类引用二进制资产的块，冻结副本要额外考虑资产生命周期）。

### 3.2 阅读页与分享页的交互降级

- **文档页**：包 `BlockContextProvider(canPatch: true, canAsk: false)`——OrbitControls 是纯客户端交互，不依赖 BlockContext，**照常可用**；点击对象追问自动降级（文档里没有对话可回问），渲染器要做的只是 `canAsk === false` 时不把对象标记为可点。这与图表块在文档页的行为完全同构，沿用即可。
- **分享页 / 预览**：不包 Provider（`INERT` 默认值）——场景照常渲染、照常可旋转，只读。分享是冻结快照（`DocSnapshot`），声明式 JSON 冻结无副作用。
- 渲染器必须写成"**交互能力全部从 BlockContext 探测**"，任何交互不得假设自己在对话流里——这是 scene3d 能在四种渲染环境（对话 / 文档 / 分享 / 工件）复用同一个渲染器的前提。

### 3.3 插入菜单：scene3d 进 `listBlocks()`

文档写视图的插入菜单**只认围栏 kind**（AGENTS §5.4b 硬规矩 6：hero / features 那类页面积木混进来只会变裸 JSON）。scene3d 作为新围栏 kind 需要加进插入菜单：

- 新块骨架取 BlockSpec 的 `example`（已有回归守着 example 必过 schema，插入即合法）；
- `docs/03-文档系统与协作/文档写路径实施说明.md` 里"插入骨架必须解析成真块"的回归项要覆盖 scene3d。

### 3.4 写路径：哪条改法归 scene3d

对齐文档写路径三条通路的既有分工（`docs/03-文档系统与协作/文档写路径实施说明.md`）：

| 改什么 | 走哪 | scene3d 的对应 |
|---|---|---|
| 块内文字 / 属性 | `patchBlockContent`（只换那一段） | 改 caption、autoRotate、背景等**顶层简单字段**：P0 就走 `zodToFields` 派生的编辑表单（schema 派生，零额外代码） |
| 增 / 删 / 移块 | `serialize.ts`（按块 span 拼切片） | scene3d 是普通围栏块，天然支持；**代价同样适用**（块间空行被规整） |
| 整篇手写 | 源码模式 | scene3d 围栏可手编；坏 JSON 进来照样降级成源码文本（3.1），**源码模式是复杂场景编辑的兜底出口** |

per-object 嵌套编辑（改某个球体的位置/颜色）**不在 P0**：`zodToFields` 长不出好的嵌套数组表单，且源码模式已经能改。若真实使用中需求强烈，P1 的形态候选是"选中场景对象 → 定位到 payload 字段"的专用检视器，另立小方案。

### 3.5 检索：让 3D 内容可搜到

文档检索走 `searchText`（写入点随 content 一起重算，AGENTS §5.4c）。scene3d 的文本字段应参与：

- `caption`（场景说明）是天然检索文本；
- 对象的 `name` / 标注（若协议含语义命名）让"双螺旋"能搜到那篇带双螺旋场景的文档。

实现上无新机制——`compose` / 文档写路径重算 `searchText` 时把 scene3d 块的文本字段并入即可，与"标签进索引"同一做法。**P0 纳入**，否则文档里的 3D 内容对检索是不可见的黑洞。

> **2026-11-06 实施发现**：比预估的还简单——`buildSearchText`（`lib/search/tokenize.ts`）是对**整篇 content** 做 tokenize（中文 Segmenter/bigram、英文词段），围栏 JSON 里的 caption 与对象名本来就随原文进了索引，**一行代码都不用改**。回归断言守住这个行为（`verify/scene3d-blocks.test.ts` 第 6 节）。

### 3.6 导出与打印（有真实的边界要划）

- **Markdown 导出**：规矩是导出与 `content` **逐字相等**——scene3d 围栏原样导出为一段 md 代码围栏，不做任何转换。接受这个代价：离开 Loom 的 md 里 3D 块就是一段 JSON。
- **打印**：浏览器打印时 WebGL canvas 多半出不来或出黑块。P0 处理：打印样式下 scene3d 容器显示降级卡（caption + 对象清单文字），不上"canvas 截图"——`toDataURL` 截图要在打印时机抓帧、时机与 WebGL 上下文保留策略都不可靠，值得做时单独立项（P2 探索项，记录于此防遗忘）。

### 3.7 文档侧验收清单

- [x] 插入菜单能插 scene3d 骨架，插入即解析成真块（`verify/document-edits` + `verify/scene3d-blocks` 回归）
- [x] `patchBlockContent` 改 caption 后原文只换那一段，其余围栏不动（回归）
- [x] `searchText` 包含 scene3d 的 caption 与对象名（回归；机制见 3.5 的实施发现）
- [x] 围栏准入：`blocks-parser` 的 `SUPPORTED_KINDS` 已加入 scene3d（实施时发现 parser 有独立硬编码清单，schema 层过了但围栏会退化——文档侧回归抓到后修复；**"三处对齐"实为四处**）
- [x] 打印显示文字降级卡（已实现：canvas `print:hidden` + 文字摘要 `print:block`；WebGL 不可用的降级卡不在 print:hidden 内，照常打印。建议实施收尾时人工 Ctrl+P 复核一次）
- [ ] 「存为文档」后场景在文档页照常渲染（compose 原样搬，设计上自动成立；待人工在 dev 里存一篇验证）
- [ ] 文档页 `canAsk: false`：对象点击不触发追问，无报错；OrbitControls 可用（渲染器已按 BlockContext 探测实现，待人工复核）
- [ ] 分享页（INERT）只读渲染正常，快照无外部依赖（payload 自包含，设计上自动成立；待人工复核）

---

## 四、实施顺序

```
第一步  共同基建：依赖安装、dynamic 边界、tokens 取色、事件、verify
第二步  scene3d 块本体：四处对齐 + 提示词接入 + 对话流交互（2.1–2.5）
第三步  文档侧接入：插入菜单、patch 表单、searchText、打印降级（3.3–3.6）
        └─ 3.1 / 3.2 的定稿与降级行为是"设计正确就自动成立"，第二步完成后回归验证即可
```

每步完成都按项目规矩：改完 `tsc --noEmit` + `pnpm verify`，扩展加载相关真起一次服务；**完成后先汇报、用户确认后再提交**。
