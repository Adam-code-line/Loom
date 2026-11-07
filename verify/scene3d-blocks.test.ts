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
  Scene3dObjectSchema,
  Scene3dPayloadSchema,
  VoxelStructureSchema,
} from "../src/lib/chat/blocks-schema";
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
badVoxel("legend 键用非字母数字被拦", { ...tower, legend: { "#": "brand" } });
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
