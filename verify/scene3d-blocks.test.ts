/**
 * scene3d 块的回归：schema 契约 + 调色板解析。
 *
 * example 必过 schema 这条由 `verify/prompt-engineering.test.ts` 统一守
 * （它遍历注册表里所有 BlockSpec），这里不重复；本文件守的是：
 *
 *   1. union 里有 scene3d、payload 契约（上限 / 枚举 / 数值范围）真的会拦坏数据；
 *   2. 颜色解析的三条路（具名 / hex / 写坏回落）与"渲染器零硬编码色值"的出口。
 *
 * 跑法：npx vitest run verify/scene3d-blocks.test.ts
 */
import {
  BlockSchema,
  Scene3dBlockSchema,
  Scene3dControlsSchema,
  Scene3dObjectSchema,
  Scene3dPayloadSchema,
  Scene3dPlayerSchema,
  VoxelStructureSchema,
} from "../src/lib/chat/blocks-schema";
import type { Scene3dMapT, Scene3dObjectT, Scene3dPayloadT } from "../src/lib/chat/blocks-schema";
import {
  CAMERA_MIN_DIST,
  collectCameraOccluders,
  collectGameEntities,
  collectObstacles,
  createGameState,
  DEFAULT_PLAYER_RADIUS,
  deriveCameraRig,
  findFreeSpot,
  followCameraDistance,
  gameMapBounds,
  MAX_STEP_DT,
  objectFootprint,
  parseGameMap,
  penetrationDepth,
  playerRadius,
  rectWalls,
  stepGame,
  stepPlayer,
  unstick,
} from "../src/components/render/scene3d/engine";
import {
  VOXEL_MAX_LAYERS,
  VOXEL_MAX_LAYER_CHARS,
  VOXEL_MAX_WIDTH,
  buildVoxelGeometries,
  countVoxels,
  expandVoxelStructure,
  voxelSummary,
} from "../src/lib/chat/voxel";
import {
  SCENE3D_PALETTE,
  SCENE3D_SERIES,
  resolveScene3dColor,
} from "../src/lib/theme/scene3d";
import { BRAND_HEX, NEUTRAL_HEX } from "../src/lib/theme/tokens";
import { blockExampleJson } from "../src/lib/chat/block-examples";
import { buildChatSystemPrompt } from "../src/lib/chat/system-prompt";
import { ensureExtensions } from "../src/lib/extensions/loader";
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { editableProps, patchBlockContent } from "../src/lib/chat/block-patch";
import { insertableBlocks } from "../src/lib/documents/serialize";
import { buildSearchText } from "../src/lib/search/tokenize";

import { check } from "./_harness";

// 提示词注入断言需要注册表就位（对齐 prompt-engineering.test 的装配方式）。
ensureExtensions();

// ── 1. union 契约 ─────────────────────────────────────────────
check(
  "BlockSchema 的 discriminated union 含 scene3d",
  BlockSchema.options.some((s) => "shape" in s && "kind" in s.shape),
);

// ── 2. 合法 payload 能过 ──────────────────────────────────────
const validPayload = {
  caption: "测试场景",
  camera: { position: [0, 6, 9], target: [0, 0, 0] },
  autoRotate: true,
  objects: [
    { name: "太阳", geometry: "sphere", params: { radius: 1.4 }, color: "brand" },
    {
      name: "地球",
      geometry: "sphere",
      params: { radius: 0.45 },
      position: [3.5, 0, 0],
      color: "neutral-500",
      animation: "orbit",
    },
  ],
};
check(
  "合法 payload 通过 payload schema",
  Scene3dPayloadSchema.safeParse(validPayload).success,
);
check(
  "补上 kind / id 后通过完整块 schema",
  Scene3dBlockSchema.safeParse({ kind: "scene3d", id: "blk_x", ...validPayload }).success,
);

// ── 3. 坏数据必须被拦 ─────────────────────────────────────────
const fail = (name: string, payload: unknown) =>
  check(name, !Scene3dObjectSchema.safeParse(payload).success);

fail("geometry 不在枚举里被拦", { geometry: "dragon" });
fail("scale 非正数被拦", { geometry: "box", scale: 0 });
fail("opacity 超出 0.05~1 被拦", { geometry: "box", opacity: 5 });
fail("animation 不在枚举里被拦", { geometry: "box", animation: "explode" });
check(
  "animation 数组组合通过校验（orbit + spin）",
  Scene3dObjectSchema.safeParse({ geometry: "box", animation: ["orbit", "spin"] }).success,
);
check(
  "animation wave（plane 专属整面波动）通过校验",
  Scene3dObjectSchema.safeParse({
    geometry: "plane",
    animation: "wave",
    params: { waveAmp: 0.5, waveFreq: 1.5, segmentsX: 32 },
  }).success,
);
fail("animation 数组内含非法值被拦", { geometry: "box", animation: ["orbit", "explode"] });
fail("animation 空数组被拦（union 的数组支路继承 min）", {
  geometry: "box",
  animation: [],
});
fail("position 不是三元组被拦", { geometry: "box", position: [1, 2] });
fail("params 里出现非数值被拦", { geometry: "box", params: { width: "3" } });

const tooMany = Array.from({ length: 65 }, () => ({ geometry: "box" as const }));
check(
  "objects 超过 64 个被拦",
  !Scene3dPayloadSchema.safeParse({ objects: tooMany }).success,
);
check(
  "objects 与 voxelStructures 全空被拦",
  !Scene3dPayloadSchema.safeParse({ objects: [], voxelStructures: [] }).success,
);

// ── 4. 颜色解析 ───────────────────────────────────────────────
check(
  "具名 brand 解析到品牌色（tokens 派生，非独立色值）",
  resolveScene3dColor("brand", 0) === BRAND_HEX[500],
);
check(
  "neutral-300 解析到中性灰阶",
  resolveScene3dColor("neutral-300", 0) === NEUTRAL_HEX[300],
);
check(
  "合法 hex 原样放行",
  resolveScene3dColor("#1B7F5A", 0) === "#1B7F5A",
);
check(
  "写坏的颜色名回落到系列色（不挂、不黑屏）",
  resolveScene3dColor("hot-pink", 2) === SCENE3D_SERIES[2],
);
check(
  "省略颜色时按序号取系列色",
  resolveScene3dColor(undefined, 0) === SCENE3D_SERIES[0],
);
check(
  "系列色序号循环（超过长度回到第一个）",
  resolveScene3dColor(undefined, SCENE3D_SERIES.length) === SCENE3D_SERIES[0],
);
check(
  "调色板里没有 0x / rgb() 之类歧义形式（词汇表封闭）",
  Object.keys(SCENE3D_PALETTE).every(
    (k) => k === "brand" || k === "brand-strong" || /^neutral-\d{1,3}$/.test(k),
  ),
);

// ── 5. 提示词按需注入（对齐 AGENTS §5.8 三道闸门的 L2）─────────
const scene3dExample = blockExampleJson("scene3d")!;

// 命中 3D 意图 → 完整示例 + 写法约束都给
const hitPrompt = buildChatSystemPrompt("画一个 DNA 双螺旋的三维模型");
check("命中 3D 意图 → scene3d 完整示例注入", hitPrompt.includes(scene3dExample));
check("命中 3D 意图 → 写法约束注入（不写代码）", hitPrompt.includes("不要写代码、不要引用外部模型"));

// 未命中 → 只有摘要行，没有完整示例
const idlePrompt = buildChatSystemPrompt("今天天气怎么样");
check("未命中 → 摘要行仍告知这条路存在", idlePrompt.includes("info string 写 scene3d"));
check("未命中 → 不给完整示例（重依赖块不进保底）", !idlePrompt.includes(scene3dExample));

// 保底语义不被稀释：普通提问的保底仍是 table + chart
check(
  "保底不变：普通提问仍给 table + chart 的完整示例",
  idlePrompt.includes(blockExampleJson("table")!) &&
    idlePrompt.includes(blockExampleJson("chart")!),
);

// "要页面"场景不注入 scene3d 示例（3D 不是页面积木）
const pagePrompt = buildChatSystemPrompt("帮我做一个产品落地页");
check("要页面 → 不注入 scene3d 完整示例", !pagePrompt.includes(scene3dExample));

// ── 6. 文档侧接入（方案 §3.3–3.6 验收）────────────────────────
// 插入菜单：scene3d 在 DOC_KINDS 白名单里，骨架取 example 且可解析成真块
const menu = insertableBlocks().find((entry) => entry.kind === "scene3d");
check("插入菜单含 scene3d（骨架取 BlockSpec.example）", Boolean(menu));
check(
  "插入的 scene3d 骨架能解析成真块（不退化成源码文本）",
  menu !== undefined &&
    parseBlocks(menu.markdown).length === 1 &&
    parseBlocks(menu.markdown)[0].kind === "scene3d",
);

// 编辑入口：editableProps 不含协议层字段（kind/id），其余字段暴露给自动表单
const docSrc = menu?.markdown ?? "";
const docBlock = parseBlocks(docSrc).find((b) => b.kind === "scene3d")!;
const props = editableProps(docBlock!);
check(
  "editableProps 暴露场景参数、剥离 kind/id",
  props !== null &&
    props.caption === "太阳系俯视：地球绕太阳公转，底座是体素观星台（可拖拽旋转视角）" &&
    !("kind" in props) &&
    !("id" in props),
);

// patchBlockContent：改 caption 只换那一段围栏，其余内容不动
const srcWithTwo = `前言。

\`\`\`chart
${JSON.stringify({ kind: "chart", id: "c1", chartType: "bar", title: "保持不动", data: [{ a: 1 }], xKey: "a", yKeys: ["a"] }, null, 2)}
\`\`\`

${docSrc}`;
const twoBlocks = parseBlocks(srcWithTwo);
const scene = twoBlocks.find((b) => b.kind === "scene3d");
const patched = patchBlockContent(srcWithTwo, scene!, { caption: "改过的说明" });
const afterPatch = parseBlocks(patched);
check(
  "patch 改 caption 后生效",
  (afterPatch.find((b) => b.kind === "scene3d") as { caption?: string })?.caption ===
    "改过的说明",
);
check(
  "patch 只换 scene3d 那一段，chart 围栏原样保留",
  patched.includes('"title": "保持不动"'),
);
check("patch 后前后文字原样保留", patched.includes("前言。"));

// 检索：buildSearchText 对整篇 content tokenize，caption 与对象名自动进索引（方案 §3.5）
const searchText = buildSearchText({
  title: "三维能力笔记",
  content: docSrc,
});
check(
  "searchText 含 caption 词汇（太阳系）",
  searchText.includes("太阳"),
  searchText.slice(0, 120),
);
check(
  "searchText 含对象名（地球）",
  searchText.includes("地球"),
);
check(
  "searchText 含英文对象词汇（sphere / orbit 来自 params 与 animation）",
  /[a-z0-9]+/.test(searchText) && searchText.includes("sphere"),
);

// ── 7. 体素结构（docs/scene3d体素结构扩展方案.md P1 验收）────────────
// 测试基准：两层小塔（与 README 文档示例同款形状，数字都是手算的）
const tower = {
  name: "瞭望塔",
  origin: [-1, 0, -1] as [number, number, number],
  cellSize: 0.5,
  legend: { s: "brand-strong", w: "neutral-300" },
  names: { s: "塔身", w: "垛口" },
  layers: ["..ww..\n..ww..", ".ssss."],
};

check("合法体素结构通过 schema", VoxelStructureSchema.safeParse(tower).success);
check(
  "纯体素 payload 通过（objects 可空，objects/voxelStructures 二选一）",
  Scene3dPayloadSchema.safeParse({ objects: [], voxelStructures: [tower] }).success,
);

// 拦截矩阵：只拦结构级越界（宽容策略的另一半在展开层）
const badVoxel = (name: string, payload: Record<string, unknown>) =>
  check(name, !VoxelStructureSchema.safeParse(payload).success);
badVoxel("legend 键多于一个字符被拦", { ...tower, legend: { "##": "brand" } });
badVoxel("legend 键用保留符 \".\" 被拦", { ...tower, legend: { ".": "brand" } });
badVoxel("legend 键用空格被拦", { ...tower, legend: { " ": "brand" } });
// "#" 是 ASCII art 画墙的通用写法：宽进严出（线上真实样本翻过车，见 §10.5）
check(
  "legend 键用 \"#\" 通过（展开层只按图例查表，字符集不设限）",
  VoxelStructureSchema.safeParse({ ...tower, legend: { "#": "brand" } }).success,
);
badVoxel("layers 为空被拦", { ...tower, layers: [] });
badVoxel(
  "层数超过 24 被拦",
  { ...tower, layers: Array.from({ length: VOXEL_MAX_LAYERS + 1 }, () => "ss") },
);
badVoxel(
  "单层字符串超长被拦",
  { ...tower, layers: ["s".repeat(VOXEL_MAX_LAYER_CHARS + 1)] },
);
check(
  "体素总量超过 4096 在 payload 层被拦",
  !Scene3dPayloadSchema.safeParse({
    objects: [],
    voxelStructures: [
      {
        legend: { s: "brand" },
        // 24 层 × 24 行 × 24 宽 = 13824 块（单层字符串恰好在 600 字符内）
        layers: Array.from(
          { length: VOXEL_MAX_LAYERS },
          () => Array.from({ length: 24 }, () => "s".repeat(24)).join("\n"),
        ),
      },
    ],
  }).success,
);

// 展开正确性：坐标 = origin + 网格序号 × cellSize
const cells = expandVoxelStructure(tower);
check("展开数量 = 非空字符数（4 垛口 + 4 塔身）", cells.length === 8);
check(
  "坐标含 origin/cellSize 换算（首个垛口的方块中心在 [0.25, 0.25, -0.75]）",
  cells.some(
    (c) =>
      c.char === "w" &&
      c.position[0] === 0.25 &&
      c.position[1] === 0.25 &&
      c.position[2] === -0.75,
  ),
);
check(
  "y 由层序号决定（方块中心：第一层 y=0.25，第二层 y=0.75）",
  cells.every((c) => (c.char === "s" ? c.position[1] === 0.75 : c.position[1] === 0.25)),
);
check("countVoxels 与展开数量一致", countVoxels(tower) === 8);

// 宽容策略：局部小错不出方块、不报错
check(
  "图例外的字符当空位忽略",
  expandVoxelStructure({ ...tower, layers: ["s?q."] }).length === 1,
);
check(
  "行尾短缺补空（短的行只出实际字符数）",
  expandVoxelStructure({ ...tower, layers: ["ss", "ssss"] }).length === 6,
);
check(
  `超宽行截断到 ${VOXEL_MAX_WIDTH}`,
  expandVoxelStructure({ ...tower, layers: ["s".repeat(30)] }).length === VOXEL_MAX_WIDTH,
);

// 摘要：降级卡 / 打印卡 / 检索共用的文字层
const summary = voxelSummary([tower]);
check(
  "voxelSummary 含结构名 / 层数 / 块数 / 部件名",
  summary.includes("瞭望塔") && summary.includes("2 层") && summary.includes("8 块") && summary.includes("塔身"),
  summary,
);

// 提示词：体素意图词（新增词示例"城堡"）
check(
  "命中体素意图（城堡）→ scene3d 完整示例注入",
  buildChatSystemPrompt("画一座城堡的立体结构").includes(scene3dExample),
);

// 检索：新 example 里体素部件的中文名进索引
check("searchText 含体素部件名（台基，来自 example 的 names）", searchText.includes("台基"));

// ── 8. 合并网格：面剔除 + voxel AO（P2，docs/scene3d体素结构扩展方案.md §2.2–2.3）
const geos = buildVoxelGeometries(tower);
check("按图例字符分成 s / w 两组", geos.size === 2);
check(
  "两组的方块数都是 4（进点击追问文案）",
  [...geos.values()].every((g) => g.blocks === 4),
);
// 塔的手算：8 块 × 6 面 = 48 次面发射，9 处邻接（w 内 4、s 内 3、塔身压垛口 2）
// 各剔除 2 次发射 → 30 个可见面 = 60 三角形 = 180 索引
const totalFaces = [...geos.values()].reduce((a, g) => a + g.faces, 0);
check("面剔除：48 − 9 处邻接 × 2 = 30 个可见面", totalFaces === 30, String(totalFaces));
check(
  "索引与面数自洽（每面 2 三角形 / 4 顶点）",
  [...geos.values()].every(
    (g) =>
      g.indices.length === g.faces * 6 &&
      g.positions.length === g.faces * 12 &&
      g.colors.length === g.faces * 12 &&
      g.normals.length === g.faces * 12,
  ),
);
check(
  "不同颜色的相贴方块同样剔除中间面（塔身压着垛口，接触面不画）",
  geos.get("s")!.faces === 16 && geos.get("w")!.faces === 14,
);

// AO：孤立方块六面敞亮 → 全部顶点 = 图例色原值（逐通道比较）
const lone = buildVoxelGeometries({ legend: { s: "brand" }, layers: ["s"] });
const loneColors = [...lone.values()][0]!.colors;
const base = resolveScene3dColor("brand", 0);
const baseN = parseInt(base.slice(1), 16);
const baseC = [
  ((baseN >> 16) & 255) / 255,
  ((baseN >> 8) & 255) / 255,
  (baseN & 255) / 255,
];
const baseR = baseC[0]!;
check(
  "孤立方块无遮蔽：所有顶点色 = 图例色（AO 满档，逐通道）",
  loneColors.every((c, i) => Math.abs(c - baseC[i % 3]!) < 1e-9),
  (() => {
    const bad = loneColors.findIndex((c, i) => Math.abs(c - baseC[i % 3]!) >= 1e-9);
    return `base=${base} firstDiffIdx=${bad} val=${loneColors[bad]} n=${loneColors.length}`;
  })(),
);

// AO：L 形（立柱旁贴一矮块）→ 矮块顶面靠近立柱的角被压暗
const elShape = buildVoxelGeometries({
  legend: { s: "brand" },
  layers: ["ss", ".s"],
  cellSize: 1,
});
const elColors = [...elShape.values()][0]!.colors;
const minR = Math.min(...elColors);
check(
  "L 形遮蔽：存在顶点被 AO 压暗（低于图例色原值）",
  minR < baseR - 1e-6,
  `min=${minR.toFixed(3)} base=${baseR.toFixed(3)}`,
);
check(
  "AO 明暗在曲线上（压暗值恰好是 0.8 档，不是任意值）",
  Math.abs(minR - baseR * 0.8) < 1e-9,
);

// 法线覆盖 ±x/±y/±z 六向（绕向正确性由 u×v = +axis 的构造保证）
const elData = [...elShape.values()][0]!;
check("法线数据存在 ±x/±y/±z 六向", (() => {
  const set = new Set(elData.normals);
  return [-1, 0, 1].every((n) => set.has(n));
})());

// ── 9. 游戏块 G1（docs/游戏块能力方案.md §2）：schema + 无头引擎 ──
// 引擎是确定性的：全部断言都是"固定输入序列 → 手算终态"，不依赖 WebGL。

/* ---- 9.1 controls / player schema ---- */

const parsedControls = Scene3dControlsSchema.parse({});
check(
  "controls 缺省值：wasd / topdown / speed 4",
  parsedControls.move === "wasd" && parsedControls.camera === "topdown" && parsedControls.speed === 4,
);
check(
  "move 不收 joystick（G2 实现了才进枚举——schema 不撒谎）",
  !Scene3dControlsSchema.safeParse({ move: "joystick" }).success,
);
check("speed 下限 0.5 被拦", !Scene3dControlsSchema.safeParse({ speed: 0.1 }).success);
check("speed 上限 20 被拦", !Scene3dControlsSchema.safeParse({ speed: 21 }).success);
check("player 缺省几何是 sphere", Scene3dPlayerSchema.parse({}).geometry === "sphere");
check("player geometry 不收 torus（枚举封闭）", !Scene3dPlayerSchema.safeParse({ geometry: "torus" }).success);

/* ---- 9.2 payload 层 ---- */

const gamePayload: Scene3dPayloadT = {
  caption: "小房间：WASD 移动，桌子和柜子是障碍",
  controls: { move: "wasd", camera: "topdown", speed: 4, bounds: 12 },
  player: { geometry: "sphere", params: { radius: 0.45 }, position: [0, 0.45, 0], color: "brand" },
  objects: [
    { name: "地板", geometry: "plane", params: { width: 20, height: 20 }, rotation: [1.5708, 0, 0] },
    { name: "桌子", geometry: "box", params: { width: 2, height: 1, depth: 1 }, position: [3, 0.5, 0], solid: true },
    { name: "柜子", geometry: "box", params: { width: 1, height: 2, depth: 1 }, position: [-2, 1, -3], solid: true },
  ],
};
check("可玩场景 payload 通过 schema", Scene3dPayloadSchema.safeParse(gamePayload).success);
check(
  "出生点超出 bounds 在 schema 层被拦（参数自相矛盾不给渲染）",
  !Scene3dPayloadSchema.safeParse({
    ...gamePayload,
    player: { ...gamePayload.player, position: [20, 0.45, 0] },
  }).success,
);
check("非游戏 payload 不受影响（controls 可省略）", Scene3dPayloadSchema.safeParse(validPayload).success);

/* ---- 9.3 footprint（声明 → 包围盒） ---- */

const desk = gamePayload.objects[1]!;
check(
  "solid box 的投影 = 中心 ± 半宽（桌子 → X[2,4] Z[-0.5,0.5]）",
  (() => {
    const b = objectFootprint(desk);
    return b !== null && b.minX === 2 && b.maxX === 4 && b.minZ === -0.5 && b.maxZ === 0.5;
  })(),
);
check("非 solid 对象不参与碰撞（地板 plane 无 solid 标记）", objectFootprint(gamePayload.objects[0]!) === null);
check("obstacles 只收 solid 对象（2 个）", collectObstacles(gamePayload.objects).length === 2);
check("玩家半径：sphere radius 0.45（与渲染器默认几何一致）", playerRadius(gamePayload.player) === 0.45);
check("玩家半径缺省 = DEFAULT_PLAYER_RADIUS", playerRadius(undefined) === DEFAULT_PLAYER_RADIUS);

/* ---- 9.4 stepPlayer：输入序列 → 终态（手算值） ---- */

const obstacles2 = collectObstacles(gamePayload.objects);

// dt 钳制：大 delta（后台标签页切回）不能瞬移，等效于 MAX_STEP_DT
check(
  "dt 钳制：dt=5 与 dt=MAX_STEP_DT 结果一致",
  JSON.stringify(stepPlayer({ x: 0, z: 0 }, { x: 0, z: 1 }, 5, 40, obstacles2)) ===
    JSON.stringify(stepPlayer({ x: 0, z: 0 }, { x: 0, z: 1 }, MAX_STEP_DT, 40, obstacles2)),
);
check(
  "负 dt 不移动（时钟倒流的兜底）",
  stepPlayer({ x: 1, z: 2 }, { x: 0, z: 1 }, -1, 40, obstacles2).z === 2,
);

// 直行：dt=1 钳到 0.1 × speed 40 = 4 个单位
const straight = stepPlayer({ x: 0, z: 0 }, { x: 0, z: 1 }, 1, 40, obstacles2);
check(
  "直行 4 单位（dt 钳制生效）",
  Math.abs(straight.z - 4) < 1e-9 && straight.x === 0,
  JSON.stringify(straight),
);

// 斜向归一化：speed 4√2、dt 0.1 → 每轴恰好 0.4（斜走不比直走快 √2 倍）
const diagonal = stepPlayer({ x: 0, z: 0 }, { x: 1, z: 1 }, 0.1, 4 * Math.SQRT2, obstacles2);
check(
  "斜向归一化：每轴 0.4（模长钳到 1）",
  Math.abs(diagonal.x - 0.4) < 1e-9 && Math.abs(diagonal.z - 0.4) < 1e-9,
);

// 障碍挡路 + 解析式滑动：朝桌子走 → 停在贴墙位置（minX − 半径 − 接触余量），
// 而不是离桌子还有一段距离的"隐形墙"。断言容差 ≥ CONTACT_EPS（1e-6，浮点）。
const blocked = stepPlayer({ x: 0, z: 0 }, { x: 1, z: 0 }, 0.1, 40, obstacles2);
check(
  "障碍挡路：停在贴墙位置 minX − r − ε ≈ 1.55",
  Math.abs(blocked.x - 1.55) < 1e-5 && blocked.z === 0,
  JSON.stringify(blocked),
);

// 贴墙滑动：斜着顶墙，X 被钳住、Z 照常走（轴分离的语义）
const slide = stepPlayer({ x: 0, z: 0 }, { x: 1, z: 1 }, 0.1, 40, obstacles2);
check(
  "贴墙滑动：X 钳在 ≈1.55，Z 照常移动（不原地点头）",
  Math.abs(slide.x - 1.55) < 1e-5 && Math.abs(slide.z - 2.8284271247461903) < 1e-9,
  JSON.stringify(slide),
);

// 反方向离开障碍：贴墙位置往回走一帧能走满（不被自己上一帧的钳制卡死）
const unblock = stepPlayer(blocked, { x: -1, z: 0 }, 0.1, 40, obstacles2);
check("贴墙后反向离开：走满一帧", Math.abs(unblock.x - (blocked.x - 4)) < 1e-9, JSON.stringify(unblock));

// bounds：活动半径外的移动整轴回退（G1 是软边界，贴边滑留给 G2 地图编码）
const bounded = stepPlayer({ x: 0, z: 0 }, { x: 1, z: 0 }, 0.1, 60, [], 5);
check("bounds 限制：一帧想走 6 个单位被拦回原点", bounded.x === 0 && bounded.z === 0, JSON.stringify(bounded));

/* ---- 9.4b 卡死脱困（线上真实故障：人物站在家具/墙里，按什么都不动） ---- */

const stuckBox = { minX: -1, maxX: 1, minZ: -1, maxZ: 1 };
/** 判定点是否仍与盒子重叠（含玩家半径）。 */
const overlapped = (p: { x: number; z: number }, b: typeof stuckBox, r: number) =>
  p.x > b.minX - r && p.x < b.maxX + r && p.z > b.minZ - r && p.z < b.maxZ + r;

const freed = unstick({ x: 0, z: 0 }, DEFAULT_PLAYER_RADIUS, [stuckBox]);
check(
  "unstick：盒中心的点被推到最近面外（贴边 + 接触余量）",
  !overlapped(freed, stuckBox, DEFAULT_PLAYER_RADIUS),
  JSON.stringify(freed),
);
check(
  "unstick：不在障碍里时原样返回（不抖）",
  JSON.stringify(unstick({ x: 5, z: 5 }, DEFAULT_PLAYER_RADIUS, [stuckBox])) ===
    JSON.stringify({ x: 5, z: 5 }),
);
const pushedOut = stepPlayer({ x: 0, z: 0 }, { x: 0, z: 1 }, 0.1, 4, [stuckBox]);
check(
  "stepPlayer：起点卡在障碍里也能动（先脱困，再走一帧）",
  pushedOut.z !== 0 || pushedOut.x !== 0,
  JSON.stringify(pushedOut),
);
check(
  "solid 的地面 plane 不算障碍（2D 碰撞收进来会把人困在地板里）",
  objectFootprint({ geometry: "plane", solid: true, params: { width: 8, height: 8 } }) === null,
);

/* ---- 9.4c 窄缝卡死（第二次线上卡死：夹在两件家具之间，缝宽 < 直径）----
 * 硬碰撞下这是无解局面：任何位移都仍重叠 → 一步都走不了，unstick 也只能
 * 在两侧之间来回弹。软碰撞（不加深即可移动）才有出路。 */

const gapA = { minX: -4, maxX: -0.3, minZ: -2, maxZ: 2 };
const gapB = { minX: 0.3, maxX: 4, minZ: -2, maxZ: 2 };
const gapStart = { x: 0, z: 0 };
const gapDepth0 = penetrationDepth(gapStart.x, gapStart.z, DEFAULT_PLAYER_RADIUS, [gapA, gapB]);
check("窄缝：构造有效（起点与两侧都重叠）", gapDepth0 > 0, String(gapDepth0));
const gapFreed = unstick(gapStart, DEFAULT_PLAYER_RADIUS, [gapA, gapB]);
check(
  "窄缝：unstick 不把人推进更深处（宁可原地，交给软碰撞）",
  penetrationDepth(gapFreed.x, gapFreed.z, DEFAULT_PLAYER_RADIUS, [gapA, gapB]) <=
    gapDepth0 + 1e-9,
  JSON.stringify(gapFreed),
);
const gapStep = stepPlayer(gapStart, { x: 0, z: 1 }, 0.1, 4, [gapA, gapB]);
check("窄缝里沿缝方向仍能移动（软碰撞）", gapStep.z > 0, JSON.stringify(gapStep));
let squeeze = gapStart;
for (let i = 0; i < 60; i++) squeeze = stepPlayer(squeeze, { x: 0, z: 1 }, 0.1, 4, [gapA, gapB]);
check(
  "沿缝一直走能自己脱离（最终深度 0，不需要外力）",
  penetrationDepth(squeeze.x, squeeze.z, DEFAULT_PLAYER_RADIUS, [gapA, gapB]) === 0,
  JSON.stringify(squeeze),
);

/* ---- 9.4d 出生点压在贴墙的沙发上：不能把人弹到墙外 ---- */

const roomWall = { minX: -4.6, maxX: -4.2, minZ: -6, maxZ: 6 };
const sofaByWall = { minX: -4.2, maxX: -3, minZ: -1.5, maxZ: 1.5 };
const onSofa = { x: -4.1, z: 0 };
const roomAnchor = { x: 0, z: 0 };
check(
  "（构造）出生点确实压在沙发+墙上",
  penetrationDepth(onSofa.x, onSofa.z, DEFAULT_PLAYER_RADIUS, [roomWall, sofaByWall]) > 0,
);
// 对照：unstick 的最小平移会穿墙（这就是"出生就把人弹到房间外面"）
const naive = unstick(onSofa, DEFAULT_PLAYER_RADIUS, [roomWall, sofaByWall]);
check("（对照）单纯推导会把人生到墙外 —— 所以不能只靠 unstick", naive.x < roomWall.minX, JSON.stringify(naive));
const placed = findFreeSpot(onSofa, DEFAULT_PLAYER_RADIUS, [roomWall, sofaByWall], {
  anchor: roomAnchor,
});
check(
  "findFreeSpot：落在合法空地上",
  penetrationDepth(placed.x, placed.z, DEFAULT_PLAYER_RADIUS, [roomWall, sofaByWall]) === 0,
  JSON.stringify(placed),
);
check("findFreeSpot：仍在屋内（视线可达，不越过墙）", placed.x > roomWall.maxX, JSON.stringify(placed));
check(
  "findFreeSpot：本来就合法时原样返回",
  JSON.stringify(findFreeSpot({ x: 0, z: 0 }, DEFAULT_PLAYER_RADIUS, [roomWall, sofaByWall])) ===
    JSON.stringify({ x: 0, z: 0 }),
);

/* ---- 9.5 相机机位：必须由场景尺度派生（真故障的防复发断言） ---- */

// 12×12、墙高 4 的房间（用户那条 payload 的尺度）：玩家出生在 z=3。
const roomObjects: Scene3dObjectT[] = [
  { name: "地板", geometry: "plane", params: { width: 12, height: 12 }, rotation: [1.5708, 0, 0] },
  { name: "后墙", geometry: "box", params: { width: 12, height: 4, depth: 0.3 }, position: [0, 2, -6], solid: true },
  { name: "前墙", geometry: "box", params: { width: 12, height: 4, depth: 0.3 }, position: [0, 2, 6], solid: true },
];
const followRig = deriveCameraRig(roomObjects, "follow");
const topRig = deriveCameraRig(roomObjects, "topdown");

check(
  "机位高度必须高于墙顶 4 米（否则俯视被墙挡死，用户看到的就是一面灰墙）",
  followRig.height > 4 && topRig.height > 4,
  JSON.stringify({ followRig, topRig }),
);
check(
  "机位跟随距离按场景跨度派生（12 米房间 → dist 至少覆盖半个房间，不是写死的 5.2）",
  followRig.dist >= 6 && topRig.dist >= followRig.dist,
  JSON.stringify({ followRig, topRig }),
);
check(
  "玩家的 12×12 地板（plane）不参与跨度估算（否则机位会退到天上）",
  JSON.stringify(deriveCameraRig([roomObjects[0]!], "follow")) ===
    JSON.stringify(deriveCameraRig([], "follow")),
);
check(
  "小场景（一个球）也有可玩机位（有下限，不会贴脸）",
  deriveCameraRig([{ geometry: "sphere", params: { radius: 0.4 } }], "follow").height >= 3,
);

/* ---- 9.6 提示词：游戏意图命中 scene3d ---- */

const gamePrompt = buildChatSystemPrompt("做一个可以走动操控角色的小游戏");
check("命中游戏意图 → scene3d 完整示例注入", gamePrompt.includes(scene3dExample));
check("游戏写法注入：controls / player / solid 的字段签名", gamePrompt.includes("可玩小游戏"));
check(
  "空格意图不命中游戏规则（摘要行兜底）",
  !buildChatSystemPrompt("今天天气怎么样").includes("可玩小游戏"),
);

/* ================================================================
 * 10. G2 玩法包：地图字符编码 + 规则状态机（方案 §八）
 * ================================================================ */

/* ---- 10.1 地图字符画展开：居中坐标 + 宽容策略 ---- */

const g2Map: Scene3dMapT = {
  cell: 1,
  legend: {
    W: { geometry: "box", params: { width: 1, height: 1, depth: 1 }, color: "neutral-600", solid: true },
    C: { geometry: "sphere", params: { radius: 0.3 }, color: "brand", collectible: 10 },
  },
  rows: ["WCW", "WWW"],
};
const parsed = parseGameMap(g2Map);
// 3 列 2 行 → 列偏移 (c−1)、行偏移 (r−0.5)：地图以 XZ 原点为中心。
// 首行 "WCW"：parsed[0] 是 W（列 0），parsed[1] 是 C（列 1 → x=0）。
check(
  "地图展开：C 在列 1 行 0 → (0, 0.3, −0.5)（以原点为中心铺开；5W+1C 共 6 实体）",
  parsed.length === 6 &&
    Math.abs(parsed[1]!.position![0]!) < 1e-9 &&
    Math.abs(parsed[1]!.position![2]! + 0.5) < 1e-9,
  JSON.stringify(parsed.map((o) => o.position)),
);
check("地图展开：实体 y 贴地（sphere → radius 0.3；box → height/2）", Math.abs(parsed[1]!.position![1]! - 0.3) < 1e-9 && Math.abs(parsed[0]!.position![1]! - 0.5) < 1e-9);
check("图例模板字段原样保留（solid / collectible 随模板展开）", parsed[1]!.collectible === 10 && parsed[0]!.solid === true);
check(
  "宽容策略：图例外字符、\".\" 与空格都当空位（\"W.W X W\" → 3 个 W）",
  parseGameMap({ cell: 1, legend: { W: g2Map.legend.W }, rows: ["W.W X W"] }).length === 3,
);
check(
  "cell 生效：cell=2 时列距翻倍",
  Math.abs(parseGameMap({ ...g2Map, cell: 2 })[0]!.position![0]! + 2) < 1e-9,
);

// 地图实体与玩法实体抽取对齐：id = 世界对象列表序号
const mapEntities = collectGameEntities(parsed);
check("地图 collectible → 玩法实体（id=1, value=10）", mapEntities.length === 1 && mapEntities[0]!.id === 1 && mapEntities[0]!.value === 10);

/* ---- 10.2 矩形边界墙：外圈 4 盒、不侵入玩地 ---- */

const rect = gameMapBounds(g2Map);
check(
  "地图范围：3×2 格 cell=1 → x ∈ [−1.5,1.5], z ∈ [−1,1]",
  rect.minX === -1.5 && rect.maxX === 1.5 && rect.minZ === -1 && rect.maxZ === 1,
  JSON.stringify(rect),
);
const walls = rectWalls(rect);
check("边界墙恰好 4 盒", walls.length === 4);
check(
  "边界墙全部在玩地外侧（不相交内部：minX≥maxX 或 maxX≤minX 或 z 同理）",
  walls.every(
    (b) =>
      b.minX >= rect.maxX || b.maxX <= rect.minX || b.minZ >= rect.maxZ || b.maxZ <= rect.minZ,
  ),
  JSON.stringify(walls),
);

/* ---- 10.3 状态机：固定输入序列 → 终态（确定性核心） ---- */

const mkEnts = (): Scene3dObjectT[] => [
  { geometry: "sphere", params: { radius: 0.3 }, position: [-2, 0.3, 0], collectible: 10, name: "金币甲" },
  { geometry: "sphere", params: { radius: 0.3 }, position: [-4, 0.3, 0], collectible: 5, name: "金币乙" },
];
const g2Rules = { mode: "move" as const, win: { score: 15 } };
// speed 10 × dt 0.1 = 每帧 1 单位：2 帧到 (−2,0)，4 帧收齐 → 15 分胜
const gs0 = createGameState({ x: 0, z: 0 }, collectGameEntities(mkEnts()), g2Rules, { obstacles: [] });
const gs1 = stepGame(gs0, { x: -1, z: 0 }, 0.1, 10);
const gs2 = stepGame(gs1, { x: -1, z: 0 }, 0.1, 10);
const gs3 = stepGame(gs2, { x: -1, z: 0 }, 0.1, 10);
const gs4 = stepGame(gs3, { x: -1, z: 0 }, 0.1, 10);
check("移动 1 帧到 (−1,0)：未触碰，分数 0", Math.abs(gs1.pos.x + 1) < 1e-9 && gs1.score === 0);
check("2 帧吃到第一枚：+10 分、实体离场", gs2.score === 10 && gs2.remaining.length === 1);
check("4 帧收齐：15 分 ≥ 目标 → won", gs4.score === 15 && gs4.status === "won", JSON.stringify(gs4));
check("纯函数：原状态不被污染（score 0、实体 2 枚）", gs0.score === 0 && gs0.remaining.length === 2);
check("终局冻结：won 后 stepGame 返回同一引用", stepGame(gs4, { x: 1, z: 0 }, 0.1, 10) === gs4);

// hazard 触碰即判负（speed 20 × dt 0.1 = 2 单位，正好踩上）
const hz = createGameState(
  { x: 0, z: 0 },
  collectGameEntities([{ geometry: "sphere", params: { radius: 0.3 }, position: [2, 0.3, 0], hazard: true }]),
  { mode: "move" as const, win: { score: 1 } },
  { obstacles: [] },
);
check(
  "hazard 判负：踩上危险物 → lost，即使 win 条件未达成",
  stepGame(hz, { x: 1, z: 0 }, 0.1, 20).status === "lost",
);

// collectAll：收完即胜（不需要分数目标）
const ca0 = createGameState(
  { x: 0, z: 0 },
  collectGameEntities([{ geometry: "sphere", params: { radius: 0.3 }, position: [-1, 0.3, 0], collectible: 3 }]),
  { mode: "move" as const, win: { collectAll: true } },
  { obstacles: [] },
);
const ca1 = stepGame(ca0, { x: -1, z: 0 }, 0.1, 10);
check("collectAll 胜利：收集清空 → won（score 3）", ca1.status === "won" && ca1.score === 3);

// 限时：倒数到 0 判负；暂停（不调 stepGame）时不流逝
const tl0 = createGameState({ x: 0, z: 0 }, [], { mode: "move" as const, win: { score: 100 }, timeLimit: 5 }, { obstacles: [] });
let tl = tl0;
for (let i = 0; i < 50; i++) tl = stepGame(tl, { x: 0, z: 0 }, 0.1, 10);
check("限时判负：5 秒 × 50 帧 dt 0.1 → timeLeft 0 → lost", tl.status === "lost" && tl.timeLeft === 0);

/* ---- 10.4 schema 契约：rules / map 的参数自洽拦截 ---- */

const g2Base = {
  controls: { move: "wasd", camera: "topdown", speed: 4 },
  player: { geometry: "sphere", position: [0, 0, 0], color: "brand" },
  objects: [] as Scene3dObjectT[],
};
const pG2ok = Scene3dPayloadSchema.safeParse({
  ...g2Base,
  map: {
    cell: 1,
    legend: {
      W: { geometry: "box", params: { width: 1, height: 1, depth: 1 }, solid: true },
      C: { geometry: "sphere", params: { radius: 0.3 }, collectible: 10 },
    },
    rows: ["WWW", "W.W", "WCW", "WWW"],
  },
  rules: { mode: "move", win: { score: 10 }, timeLimit: 60 },
});
check("合法 G2 payload（纯地图 + rules）通过", pG2ok.success);
check("mode 缺省默认 move（schema 不撒谎：枚举只收已实现的）", pG2ok.success && pG2ok.data.rules!.mode === "move");
check(
  "rules 不配 controls → 拒（玩法构件没有输入就是死局）",
  !Scene3dPayloadSchema.safeParse({ ...g2Base, objects: [], rules: { win: { score: 1 } }, map: undefined }).success ||
    !Scene3dPayloadSchema.safeParse({ controls: undefined, player: undefined, objects: [{ geometry: "sphere" }], rules: { win: { score: 1 } } }).success,
);
check(
  "map 不配 controls → 拒",
  !Scene3dPayloadSchema.safeParse({
    player: { geometry: "sphere" },
    objects: [{ geometry: "sphere" }],
    map: { legend: { W: { geometry: "box" } }, rows: ["W"] },
  }).success,
);
check(
  "win 既没 score 也没 collectAll → 拒",
  !Scene3dPayloadSchema.safeParse({ ...g2Base, objects: [{ geometry: "sphere", collectible: 1 }], rules: { win: {} } }).success,
);
check(
  "rules 但场景无任何 collectible/hazard → 拒（胜利条件永不可达）",
  !Scene3dPayloadSchema.safeParse({ ...g2Base, objects: [{ geometry: "sphere" }], rules: { win: { score: 1 } } }).success,
);
check(
  "map 图例里的 collectible 也算目标实体（rules + map 图例可通过）",
  Scene3dPayloadSchema.safeParse({
    ...g2Base,
    map: { legend: { C: { geometry: "sphere", params: { radius: 0.3 }, collectible: 5 } }, rows: ["C"] },
    rules: { win: { collectAll: true } },
  }).success,
);
// 非空格数上限：252 过 / 258 拒（6 行 × 43 字符）
const capRows = (n: number) => Array.from({ length: 6 }, () => "W".repeat(n));
check(
  `地图非空格 ≤ ${252} 通过`,
  Scene3dPayloadSchema.safeParse({
    ...g2Base,
    map: { legend: { W: { geometry: "box", solid: true } }, rows: capRows(42) },
  }).success,
);
check(
  "地图非空格超上限（258）→ 拒",
  !Scene3dPayloadSchema.safeParse({
    ...g2Base,
    map: { legend: { W: { geometry: "box", solid: true } }, rows: capRows(43) },
  }).success,
);

/* ---- 10.5 图例键字符集：宽进严出（真实翻车样本） ---- */

// 线上真实样本：模型用 "#" 画墙（ASCII art 惯例），曾被"图例键必须是字母数字"
// 整块拒掉 → 渲染层静默退回源码卡片（用户看到的是 JSON，不是游戏）。
const coinRunMap = {
  rows: [
    "#################",
    "#o.o.o.o.o.o.o.o#",
    "#...............#",
    "#.o.o.o.o.o.o.o.#",
    "#...............#",
    "#...x.......x...#",
    "#...###...###...#",
    "#.....x...x.....#",
    "#...............#",
    "#.o.o.o.o.o.o.o.#",
    "#...............#",
    "#o.o.o.o.o.o.o.o#",
    "#################",
  ],
  legend: {
    "#": { geometry: "box" as const, params: { width: 1, height: 1.2, depth: 1 }, color: "neutral-600", solid: true },
    o: { geometry: "box" as const, params: { width: 0.5, height: 0.5, depth: 0.12 }, color: "#ffcc33", collectible: 1, animation: "spin" as const },
    x: { geometry: "cone" as const, params: { radius: 0.32, height: 0.9 }, color: "#e5484d", hazard: true },
  },
};
const coinRun = {
  ...g2Base,
  player: { geometry: "box" as const, position: [0, 0.6, 0] as [number, number, number], color: "brand" },
  map: coinRunMap,
  rules: { mode: "move" as const, win: { score: 24 }, timeLimit: 60 },
};
const coinParsed = Scene3dPayloadSchema.safeParse(coinRun);
check("真实样本：图例键 \"#\"（墙的通用写法）通过校验", coinParsed.success);
check(
  "真实样本展开：96 实体（62 墙 + 30 金币 + 4 尖刺）",
  coinParsed.success &&
    (() => {
      const objs = parseGameMap(coinParsed.data.map!);
      return (
        objs.length === 96 &&
        objs.filter((o) => o.solid).length === 62 &&
        objs.filter((o) => o.collectible !== undefined).length === 30 &&
        objs.filter((o) => o.hazard === true).length === 4
      );
    })(),
);
check(
  "真实样本：出生点 (0,0) 落在自由格（无墙贴脸）",
  coinParsed.success &&
    (() => {
      const objs = parseGameMap(coinParsed.data.map!);
      return !objs.some(
        (o) =>
          o.solid === true &&
          Math.abs(o.position![0]!) < 0.85 &&
          Math.abs(o.position![2]!) < 0.85,
      );
    })(),
);
check(
  "图例键任意单字符都收（+ / * / 中文“墙”）",
  Scene3dPayloadSchema.safeParse({
    ...g2Base,
    map: {
      legend: {
        "+": { geometry: "box", solid: true },
        "*": { geometry: "sphere", collectible: 1 },
        墙: { geometry: "box", solid: true },
      },
      rows: ["+*+", "墙.墙"],
    },
    rules: { win: { collectAll: true } },
  }).success,
);
check(
  "图例键仍拒多字符 / 空格 / \".\"（它们是空位记号）",
  !Scene3dPayloadSchema.safeParse({
    ...g2Base,
    map: {
      legend: {
        "##": { geometry: "box" },
        " ": { geometry: "box" },
        ".": { geometry: "box" },
        o: { geometry: "sphere", collectible: 1 },
      },
      rows: ["o"],
    },
    rules: { win: { collectAll: true } },
  }).success,
);

/* ---- 10.6 提示词：收集意图与写法注入 ---- */

check(
  "收集意图命中 → 注入收集玩法写法（rules/map 字段签名）",
  buildChatSystemPrompt("做一个收集金币的小游戏").includes("收集玩法"),
);
check(
  "收集意图命中 → 注入格子地图写法",
  buildChatSystemPrompt("做一个收集金币的小游戏").includes("格子地图"),
);

/* ---- 10.7 提示词：多房间世界（2026-11-16 线上翻车回归）----
 * 真实输入："做一个有两个房间的世界，客厅和厨房，中间有门连通" ——
 * 当时意图词表一个都没命中，完整示例没注入，模型凭 brief 画成单块双房
 * 纯展示（没有 controls，走不动）。三条断言锁住修法。 */

const roomPrompt = buildChatSystemPrompt("做一个有两个房间的世界，客厅和厨房，中间有门连通");
check(
  "多房间意图命中 → 注入 scene3d 完整示例（不再是只有一行 brief）",
  roomPrompt.includes("scene3d") && roomPrompt.includes("一间房一个块"),
);
check(
  "多房间意图命中 → 给了 world/room/doors 的可抄骨架",
  roomPrompt.includes('"world":{"id":"house"') && roomPrompt.includes('"doors":[{"at"'),
);
check(
  "多房间意图命中 → 明说“不要在一个块里画两间房”",
  roomPrompt.includes("不要在一个块里画两间房"),
);
check(
  "多房间意图命中 → 要求留出通道（家具摆太挤会把人卡在缝里）",
  roomPrompt.includes("留 ≥1.2 的通道"),
);
check(
  "收集玩法在提示词里是“仅当明确要求”，不再是默认玩法",
  roomPrompt.includes("默认不要给 rules"),
);
// 示例自己写错就是最贵的错：模型照着抄，且"看起来是官方给的"
check(
  "多房间示例里 doors[].at 是 [x,z] 两个数（曾误写成 [0,0,-5] 教坏模型）",
  roomPrompt.includes('"at":[0,-5]') && !roomPrompt.includes('"at":[0,0,-5]'),
);

/* ---- 10.8 真实坏样本：少引号的键名 + 三元组 door.at（2026-11-16 线上）----
 * 用户贴的原始块里有两处错误，各自把整块降级成一张"错误卡片"：
 *   1. `"params":{"width":1,height:0.8,...}` —— 键名只有一个引号（JSON 语法错）
 *   2. `"doors":[{"at":[0,0,-5],...}]`      —— 门的落点写成了 xyz 三元组
 * 两处都是**语义明确**的笔误，解析侧能安全恢复，不该让用户看见降级卡。 */

const brokenPayload = `{
  "world": {"id": "home", "title": "我的家"},
  "room": {"id": "living", "title": "客厅"},
  "controls": {"move": "wasd", "camera": "follow", "speed": 3.5},
  "player": {"geometry": "sphere", "position": [0, 0, 2], "color": "#e0574f"},
  "objects": [
    {"name": "地板", "geometry": "plane", "params": {"width": 10, "height": 10}},
    {"name": "沙发", "geometry": "box", "position": [0, 0.45, -2.8], "params": {"width": 3.2, "height": 0.9, "depth": 1}, "solid": true},
    {"name": "边柜", "geometry": "box", "position": [4.3, 0.4, 2], "params": {"width": 1, height: 0.8, "depth": 2}, "solid": true}
  ],
  "doors": [{"at": [0, 0, -5], "to": {"room": "kitchen"}, "label": "通往厨房"}]
}`;

const brokenParsed = parseBlocks("```scene3d\n" + brokenPayload + "\n```");
const brokenBlock = brokenParsed[0];
check(
  "坏样本（裸键名 height）：修复后是 scene3d 块，不再是 degraded",
  brokenBlock?.kind === "scene3d",
  brokenBlock?.kind,
);
check(
  "坏样本：doors[].at 的 xyz 三元组归一成 [x, z]（取第 1、3 个）",
  brokenBlock?.kind === "scene3d" && JSON.stringify(brokenBlock.doors?.[0]?.at) === "[0,-5]",
  brokenBlock?.kind === "scene3d" ? JSON.stringify(brokenBlock.doors?.[0]?.at) : "n/a",
);
check(
  "坏样本：修复只动键名，字符串内容原样保留",
  brokenBlock?.kind === "scene3d" &&
    brokenBlock.objects.some((o) => o.name === "边柜" && o.params?.height === 0.8),
);

// 尾逗号：最常见的手写 JSON 笔误之一
const trailingComma = parseBlocks(
  '```scene3d\n{"controls":{"move":"wasd","speed":3},"objects":[{"geometry":"box"},],}\n```',
)[0];
check("尾逗号：修复后能解析", trailingComma?.kind === "scene3d", trailingComma?.kind);

// 安全边界：字符串里的"冒号 + 裸词"不能被当成键名改写
const colonInString = parseBlocks(
  '```scene3d\n{"room":{"id":"living","title":"注意: 这里不是键名"},"controls":{"move":"wasd","speed":3},"objects":[{"geometry":"box"}],}\n```',
)[0];
check(
  "字符串里的 `注意: 这里` 不被误改（修复只认结构位置的裸键名）",
  colonInString?.kind === "scene3d" && colonInString.room?.title === "注意: 这里不是键名",
  colonInString?.kind === "scene3d" ? colonInString.room?.title : colonInString?.kind,
);

// 修不了的就该降级：缺右括号不猜
const unrepairable = parseBlocks('```scene3d\n{"objects":[{"geometry":"box"}\n```')[0];
check(
  "修不了的语法错（缺括号）仍降级 —— 不猜",
  unrepairable?.kind === "degraded",
  unrepairable?.kind,
);

/* ---- 10.9 机位：玩家贴墙时视线不能被墙顶截断（2026-11-16 截图）----
 * 真实故障：走到南墙边，相机在 z+dist 被推到墙外，视线在墙的位置只剩 1.07 米，
 * 低于 1.5 米的墙顶 → 整屏一面灰墙。deriveCameraRig 只保证"相机比墙高"，
 * 没保证"视线在墙处比墙顶高"。修法是贴墙时把相机拉近（视线更陡）。 */

const southWall: Scene3dObjectT = {
  name: "南墙",
  geometry: "box",
  position: [0, 0.75, 5],
  params: { width: 10, height: 1.5, depth: 0.4 },
  solid: true,
};
const wallOccluders = collectCameraOccluders([southWall]);
const wallRig = deriveCameraRig([southWall], "follow");
/** 视线在墙内侧（minZ）处的高度：相机 (x, height, z+dz) 到玩家 (x, 0.6, z)。 */
const sightYAtWall = (playerZ: number, dz: number) => {
  const t = (4.8 - playerZ) / dz;
  return 0.6 + t * (wallRig.height - 0.6);
};

check(
  "遮挡体收集：solid 的墙进列表（带顶高 1.5）",
  wallOccluders.length === 1 && wallOccluders[0]!.top === 1.5,
  JSON.stringify(wallOccluders),
);
check(
  "房间中央：相机不收缩（默认观感不变）",
  followCameraDistance({ x: 0, z: 0 }, wallRig, wallOccluders) === wallRig.dist,
);
const nearWallDz = followCameraDistance({ x: 0, z: 4.35 }, wallRig, wallOccluders);
check("贴南墙：相机被拉近（视线抬陡）", nearWallDz < wallRig.dist, `${nearWallDz} < ${wallRig.dist}`);
check(
  "贴南墙：视线在墙内侧高于墙顶（否则整屏一面墙）",
  sightYAtWall(4.35, nearWallDz) > 1.5,
  sightYAtWall(4.35, nearWallDz).toFixed(2),
);
check(
  "侧墙不误伤：x 走廊不覆盖玩家时不收缩",
  followCameraDistance(
    { x: 0, z: 2 },
    wallRig,
    collectCameraOccluders([
      { geometry: "box", position: [5, 1, 0], params: { width: 0.4, height: 2, depth: 10 }, solid: true },
    ]),
  ) === wallRig.dist,
);
check(
  "贴到极限：不低于最小距离（再近会切到角色）",
  followCameraDistance({ x: 0, z: 4.75 }, wallRig, wallOccluders) === CAMERA_MIN_DIST,
  String(CAMERA_MIN_DIST),
);
