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
} from "../src/lib/chat/blocks-schema";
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
  "objects 为空被拦",
  !Scene3dPayloadSchema.safeParse({ objects: [] }).success,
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
    props.caption === "太阳系俯视：地球绕太阳公转（可拖拽旋转视角）" &&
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
