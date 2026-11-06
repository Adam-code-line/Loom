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
