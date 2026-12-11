# scene3d 体素结构扩展方案（P1 + P2 已实施）

> 记录日期：2026-11-07
> 状态：**P1、P2 均已实施**（实施发现见 §六）。greedy meshing 明确不做（理由见 P2 发现）。
> 前置：`docs/02-3D与世界块/Three.js三维能力方案.md` 已于 2026-11-06 实施（scene3d 块已上线，含文档侧接入）。
> 本文回答四个问题：体素用什么表示法、schema 怎么扩、要不要引开源库、分期怎么走。
> 实施时任何"当时想清楚了"的取舍都应回填到本文对应小节。

---

## 零、定位与动机

判定标准沿用基线方案：**一个功能，要么增强"对话里的块"，要么不做**。

动机：想让 AI 能表达 **Minecraft 式的方块堆叠结构**——建筑、机械、晶格、像素艺术、三维数据阵列。现有协议表达不了这类东西：

- 7 种原语是"少量几何体的精确摆放"，而体素结构是**大量同质小立方体的宏观堆叠**；
- 一间小屋 = 几百个 cube，`objects` 上限 64 直接爆掉；
- 更致命的是**坐标手写错误率**：AI 手写几百个 position 数组几乎必错。体素结构恰恰需要一个"错误在结构上不可能发生"的表示法（见 §1.1，这是本方案最关键的决策）。

**本方案是 scene3d 协议的扩展，不是新块类型**。`kind` 仍是 `scene3d`，从而**零成本继承**全部既有机制：围栏解析与降级、WebGL 探测、`next/dynamic` 按需加载、文档插入/编辑/检索/打印、分享页 INERT。避免了"第五处对齐"的大半成本（对齐清单见 §1.3）。

---

## 一、核心设计：体素怎么声明

### 1.1 表示法：分层 ASCII + 图例（最关键的决策）

把结构按 Y 层切成二维字符画，AI 只写"每层长什么样"：

```
"voxelStructures": [{
  "name": "瞭望塔",
  "origin": [-2, 0, -2],
  "cellSize": 0.5,
  "legend": { "#": "brand-strong", "w": "neutral-300", "d": "neutral-600" },
  "names":   { "#": "主塔",   "w": "垛口",     "d": "基座" },
  "layers": [
    "..ww..",
    "..##..",
    ".####.",
    "######"
  ]
}]
```

- `legend`：字符 → 调色板名（复用 `resolveScene3dColor` 的封闭词汇表，**不新增颜色来源**，`theme-tokens` 守卫自动覆盖）；
- `names`：字符 → 中文名，供点击追问与检索（体素逐块点击太碎，交互粒度是**材料分组**）；
- `origin` + `cellSize`：结构在场景中的摆放与方块尺寸；
- `.` 恒为空位（不在 legend 里出现，字符闭集校验的保留字）。

**为什么是这个表示法**，三个决定性优势：

1. **对 AI 极其友好**：LLM 写二维字符网格远比写三维坐标可靠；坐标由索引自动算出，**数学错误在结构上不可能发生**——这比现有 position 数组更稳，是"表示法即正确性"；
2. **对 Zod 可校验**：图例字符是封闭集合、层数/边长/总量设上限、逐层维度一致性检查——校验失败照旧走 `block.degraded` 降级，协议哲学不破；
3. **Token 效率高**：16×16×10 的城堡 ≈ 2.5K 字符，比几百个对象 JSON 小一个量级，且人类可读（围栏退化成源码文本时用户仍能看懂结构）。

### 1.2 落选的表示法（诚实记录）

| 候选 | 落选理由 |
|---|---|
| 逐方块对象列表 `{position, color}[]` | 爆 64 上限；AI 手写坐标必错；JSON 体积爆炸 |
| Base64 / RLE 压缩串 | AI 写不出、校验不了细节、退化后不可读 |
| 引用外部模型文件（MagicaVoxel `.vox` / Minecraft `.schem`） | 违反"payload 自包含"（基线 §2.2）——定稿即断开、存为文档、分享快照全都要靠围栏自带数据；且二进制是给人类作者用的，AI 不该吐二进制 |

### 1.3 schema 形态（草案）与对齐清单

payload 增加可选字段（`blocks-schema.ts` 的 `scene3dPayloadShape`）：

```
voxelStructures: array(max 2) of {
  name?: string(40),
  origin?: vec3,              // 默认原点
  cellSize?: number(>0),      // 默认 0.5
  legend: record(单字符, paletteName),   // 字符闭集：A-Za-z0-9，"."保留
  names?: record(同键, string(20)),
  layers: array(string, min 1, max 24),  // 每层一串，层内等长
}
```

校验规则（宽容策略，见 §五）：

- 每层字符必须在 `legend ∪ "."` 闭集内；
- 层内等长不**强制**（短的行右侧视为空——AI 截断行尾是高频小错，宽容掉）；**层数与总方块数超限才整体拒绝**；
- 总方块数硬上限 **4096**（移动端渲染 + 提示词体积双保险）；
- `layers` 非空、`legend` 非空、legend 键不与 "." 冲突。

**对齐清单**（`kind` 不变，比新块少两处）：

1. `blocks-schema.ts`：payload 子 schema + 校验；
2. `SceneCanvas.tsx`：体素展开与渲染（§2）；`Scene3dBlock.tsx` 的 `objectSummary` 扩展（结构尺寸 + names）；
3. `builtin-blocks.ts`：example 增补一个体素小结构、description 提及体素表达；
4. `system-prompt.ts`：FENCE_DOCS 的 scene3d rules 增补体素写法；`block-examples.ts` 的 INTENT_RULES 增词（建筑/城堡/塔/像素/体素/方块/堆积…）；
5. `verify/scene3d-blocks.test.ts`：扩节（§四）。

`blocks-parser` / `serialize` / `block-patch` / `buildSearchText` **都不用动**——它们按 `kind` 工作，`kind` 没变（这是扩展而非新块的最大红利；基线"四处对齐"的教训仍适用于"将来加新块"时）。

---

## 二、渲染实现：不引任何开源库

### 2.1 选型结论：three 内置 `InstancedMesh`，其他全部不用

| 方案 | 判断 |
|---|---|
| **`InstancedMesh`**（three 内置） | **采用**。几千个 cube 一个 draw call，逐实例上色（`instanceColor`），移动端无压力。体素在这里是"展示"不是"游戏"，内置能力绰绰有余 |
| `noa-engine` / `voxel.js` | 体素**游戏**引擎（物理/区块/碰撞/存档）——范围错配，引了就是负资产 |
| `three-voxel-loader`（`.vox`） | 服务于外部文件加载；本方案 payload 自包含，用不上 |
| greedy meshing（Mikola Lysenko《Meshing in a Minecraft Game》） | 性能优化术（合并共面面片）。4096 上限内 InstancedMesh 足够；真遇到瓶颈再作为内部优化引入，仍无新依赖 |

### 2.2 展开逻辑写成纯函数（可测性的关键）

`layers + legend → 实例矩阵`（每个方块的坐标与颜色）必须是**纯函数**，放 `src/lib/chat/` 或 `src/lib/theme/` 下（建议新文件 `src/lib/chat/voxel.ts`），**渲染层只消费它的输出**。这样全部校验与展开行为都能在 vitest 里断言，测试不碰 three——这是从基线"scene3d 渲染器不可单测"上学到的补偿设计。

### 2.3 视觉质量：voxel AO（P2，但它是分水岭）

体素场景"精致还是廉价"的分水岭是**逐顶点环境光遮蔽**：按角落邻居占用情况压暗立方体棱角，几十行代码、零依赖。P1 先用方向光 + 半球光出效果，P2 紧随补 AO——若 P1 验收时观感不行，AO 提前进 P1。

### 2.4 相机自适应取景

大结构 + 现有固定默认机位必然装不下：渲染器按**全部内容的包围盒**（objects + voxelStructures 展开后）自动算机位距离，payload 的 `camera` 降级为可选覆盖。这对现有 7 原语场景也是顺手的体验改进。

### 2.5 交互：材料分组的点击与悬浮

- `names` 有值的字符 → 该材料**所有实例**可点击，追问文案："结构「瞭望塔」里的「主塔」（共 n 块）是什么？展开讲讲它的作用"（复用 `useBlockContext().ask`；文档/分享页 canAsk=false 自动退化纯展示，机制现成）；
- 悬浮高亮：整组实例 emissive 提亮（对齐现行 hover 方案）。

### 2.6 降级、打印、事件、颜色——全部继承

- WebGL 不可用降级卡与打印文字卡：`objectSummary` 扩展为"结构名（w×h×d，n 块：主塔、垛口…）"；
- 事件零新增：校验失败走 `block.degraded`（带 reason），渲染结果走既有 `scene3d.render`；
- 颜色走 `legend → resolveScene3dColor`，tokens 派生不变。

---

## 三、提示词接入

- FENCE_DOCS 的 scene3d rules 增补：体素适合"大量同质方块组成的宏观结构"，给 layers/legend 写法一行 + 上限提醒；
- **few-shot 体积预算**：example 里只放一个 5 层 × 6×6 的小塔（约 350 字符）——ASCII example 是本方案提示词成本的大头，要克制；
- INTENT_RULES 增词注意误中取舍（"方块"会误中"方块字"之类，沿表既定"宁可多注入"哲学）；
- 瘦身阈值会随摘要/rules 增量再动一次（预期 +30~60 字，届时按实情调并注明）。

---

## 四、回归测试计划（扩 `verify/scene3d-blocks.test.ts`）

- 校验矩阵：闭集外字符 / 超层 / 超 4096 / 空 legend / legend 含 "." → 拒；行尾短缺 → 宽容通过；
- 纯函数展开：layers+legend → 坐标与颜色的正确性（含 origin/cellSize 换算）；
- example 过 schema（硬规矩 2）；
- 命中"建筑/城堡"意图 → 体素 rules 注入；"要页面"不注入；
- `objectSummary` 含结构名与 names；
- 全量跑 `pnpm verify`（含 theme-tokens 守卫——若把 voxel.ts 收进检查范围，颜色必须来自 tokens 模块）。

---

## 五、风险与取舍（诚实清单）

1. **AI 写层的维度不一致是最高频错误** → 已定宽容策略：行尾短缺补空、多余字符忽略；层数暴增/总量超限才整体拒绝。宁可出"缺一角的塔"也不出"退化成源码的整个场景"；
2. **Token 体积**：大结构的 layers 是长文本，4096 块 ≈ 24 层 × 24 字符 ≈ 全部预算；提示词里引导"从小的开始，需要更大再说"；
3. **移动端**：4096 上限 + 现有 `dpr [1,2]` 封顶已够；不做 per-voxel raycast 优化前，点击拾取用 InstancedMesh 自带 raycast（three 已优化）；
4. **检索噪音**：legend 的 names 进索引是有用信号（"主塔"能搜到），JSON 坐标数字会被 tokenize 但无害；
5. **明确不做**：物理/破坏/放置/世界编辑（游戏域）；体素级独立动画（结构整体动画复用现有 spin/float/orbit/wave）。

---

## 六、分期与验收清单

**P1（体素表达可用）——已实施 2026-11-07**

- [x] schema + 纯函数展开 + 校验矩阵（含宽容策略；纯函数在 `src/lib/chat/voxel.ts`，测试不碰 three）
- [x] InstancedMesh 渲染 + legend 分组点击/悬浮 + 相机自适应（自动取景仅在没有 camera 字段时生效，写了就完全尊重）
- [x] example 增体素（太阳系 + 观星台底座，教"字符画 + 图例"格式）+ FENCE_DOCS rules + INTENT_RULES 词
- [x] objectSummary / 打印降级扩展；verify 扩节全绿（382 条）
- [x] 人工复核：对话生成一座小建筑、存为文档、打印预览（需求方已完成）

> **实施发现**：
> 1. `objects` 从"必填 ≥1"放宽为"可与 voxelStructures 二选一"（`.default([])`）——纯体素场景不该被迫凑几何体；"两者全空"由 payload 级 superRefine 拦。
> 2. 相机自适应顺带惠及所有旧场景：不再写 camera 的 payload 按内容包围盒取景，大体素结构装不下的隐患在机制上消除。
> 3. InstancedMesh 的实例矩阵写入后必须 `computeBoundingSphere()`，否则点击拾取的包围球是错的（three 不会自动重算）。
> 4. 瘦身阈值 4760 → 4800：description 增补体素句 → 索引行 +5 字，合法增量（"要页面"场景不注入体素 rules 与 example）。

**P2（观感与规模）——已实施 2026-11-07**

- [x] voxel AO（棱角压暗）+ 面剔除合并网格
- [x] greedy meshing：**明确不做**（见下方发现）
- [x] 多结构布局编排（origin 相对定位约定进 schema describe 与 FENCE_DOCS rules）
- [x] 人工复核由需求方完成后提交

> **P2 实施发现**：
> 1. **AO 与 InstancedMesh 不可兼得**：AO 需要逐顶点明暗，而实例网格全体共享一份几何体。渲染载体因此从 InstancedMesh 换成**面剔除的合并网格**（每图例字符组一个 BufferGeometry，顶点色 = 图例色 × AO 明暗）。副作用全是好的：只画暴露面，三角形数从"方块数 × 12"降到"外壳面 × 2"。
> 2. **greedy meshing 明确不做**：greedy 合并共面面片后，一个四边形横跨多个方块，逐顶点 AO 会插值失真（AO 与 greedy 在经典实现里互斥）；剔除后的面数在 4096 上限内很小，实测无瓶颈动机。
> 3. AO 用 classic 0fps 算法（侧面两面 + 对角三邻居定等级，明暗曲线 [0.42, 0.62, 0.8, 1]），四边形对角线按 AO 和翻转防马鞍面；绕向正确性由 FACE_DEFS 的 u×v = +axis 构造保证，不靠运行时猜测。
> 4. 顺带修正 P1 的半格偏移：`expandVoxelStructure` 的 position 语义从"格子角"改为"方块中心"（origin + (grid + 0.5) × cellSize）——P1 用 InstancedMesh 时盒子中心落在格子角上，整体偏了半格，当时无人察觉。
> 5. AO 烘焙在 `buildVoxelGeometries` 纯函数里完成，测试照旧不碰 three（30 面塔、AO 0.8 档、六向法线等全部可断言）。

---

## 七、landing 展示：「MC 经典村民小屋」（已实施 2026-11-07）

体素能力落库后立刻补的落地展示：Hero 演示面板的第三形态（流式渲染 / 3D 场景 / **MC 小屋**），让访客不用配置任何东西就能看到体素协议长什么样。

**设计要点**：

1. **payload 零手写坐标**：小屋是十层字符画（9×9 网格，小屋占中间 7×7）——圆石基座圈 + 橡木地板、四角原木角柱、两格橡木门、双层玻璃窗、云杉屋顶出檐一格 + 阶梯收顶，共 410 块。这正是 §1.1 表示法的现身说法；
2. **配色取自 MC 材质**（6 位 hex 直写）：橡木板 `#BC9862`、圆石 `#8C8C8C`、原木 `#6B5233`、玻璃 `#C3DDF0`、屋顶 `#503826`——不用调色板名，因为这里要的就是"像 MC"；
3. **不写 camera**：交给 P2 的内容包围盒自动取景——大 payload 不写机位也能完整装下，本身就是新能力的演示；
4. **播放器泛化**：`Scene3dShowcase` 从织机专用改为通用流式场景播放器，`SCENE3D_DEMOS = { loom, villager }` 走同一链路；流式节奏按文本长度自适应（目标全程约 1.5 秒），大小 payload 观感一致。

**实施发现**：

- **tab 名与 demo 键是两套词表**：tab 叫 `scene3d`/`voxel`，demo 键叫 `loom`/`villager`。初版把 tab 值直接当 demo 键传（`demo={tab as Scene3dDemoKind}`），`SCENE3D_DEMOS["scene3d"]` 是 undefined，一进 3D tab 即崩。修复为显式映射（`tab === "voxel" ? "villager" : "loom"`）——教训：两套命名并存时，映射点必须显式，类型断言会把词表错配静默放行；
- landing 文案的"不写死数字"守卫（`landing.test` 的正则）会拦 hint 里的方块计数——初稿写了"312 个方块"被测试拦下，改为无数字表述。数字类文案一律走 `registryStats` 实时读。

---

## 附：与基线方案的关系

- 基线：`docs/02-3D与世界块/Three.js三维能力方案.md`（已实施）——本方案复用其全部基建，不重复其决策；
- 本方案实施后，基线 §2.2 的"objects 是有限原语"表述需补一句"另有体素结构这种宏观原语"；基线的"四处对齐"清单**不**受影响（kind 不变）。
