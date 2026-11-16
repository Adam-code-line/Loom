/**
 * degraded 块（解析失败的"看得见的降级"）自检。
 *
 *   npx vitest run verify/blocks-degraded.test.ts
 *
 * 背景：围栏解析失败以前只是退回 markdown——用户看到一坨 JSON，原因只进
 * `block.degraded` 事件。线上真实翻车（图例键 "#" 被拒）时，用户只能问
 * "这是出现问题了吗"。现在失败产出 degraded 块：原因 + 校验错误 + 原文。
 *
 * 覆盖：
 *   1. 四种失败原因都产出 degraded（schema_invalid / json_parse_failed /
 *      bare_array / not_an_object），issues 是"路径 + 消息"的人话
 *   2. 流式期间仍是 pending（骨架屏），定稿后才显 degraded
 *   3. 不重复：围栏原文不再额外产出一个 markdown 块
 *   4. 引用复用与 id 稳定（流式每帧重解析的既有契约）
 *   5. degraded 通过 BlockSchema；注册为 internal（不进示例自检 / 提示词）
 */
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { BlockSchema } from "../src/lib/chat/blocks-schema";
import { getBlock } from "../src/lib/extensions/registry";
import { validateBlockExamples } from "../src/lib/chat/block-examples";
import { ensureExtensions } from "../src/lib/extensions/loader";

import { check } from "./_harness";

ensureExtensions();

/* ---- 1. 四种失败原因 ---- */

// schema_invalid：合法 JSON，但图例键 "." 是保留空位（真实的越界样本）
const schemaBad = parseBlocks(
  '```scene3d\n{"kind":"scene3d","caption":"x","controls":{"move":"wasd"},"objects":[{"geometry":"sphere"}],"map":{"legend":{".":{"geometry":"box"}},"rows":["."]}}\n```',
);
const sb = schemaBad.find((b) => b.kind === "degraded");
check(
  "schema_invalid → degraded（blockKind / reason 正确）",
  sb?.kind === "degraded" &&
    sb.blockKind === "scene3d" &&
    sb.reason === "schema_invalid",
  JSON.stringify(schemaBad.map((b) => b.kind)),
);
check(
  "issues 是人话：字段路径 + 校验消息（不是错误码）",
  sb?.kind === "degraded" &&
    sb.issues.length > 0 &&
    sb.issues.some((i) => i.startsWith("map.legend")) &&
    sb.issues.some((i) => /图例键|Invalid/i.test(i)),
  sb?.kind === "degraded" ? sb.issues.join(" | ") : "",
);
check(
  "原文保留（用户可直接改参数贴回去）",
  sb?.kind === "degraded" &&
    sb.source.includes('"scene3d"') &&
    sb.source.includes("objects"),
);

// json_parse_failed：语法错误消息进 issues
const parseBad = parseBlocks("```chart\n{这不是合法 JSON\n```");
const pb = parseBad.find((b) => b.kind === "degraded");
check(
  "json_parse_failed → degraded（issues 带解析错误）",
  pb?.kind === "degraded" &&
    pb.reason === "json_parse_failed" &&
    pb.issues.length > 0 &&
    /position|Unexpected|JSON/i.test(pb.issues[0]!),
  pb?.kind === "degraded" ? pb.issues[0] : "",
);

// bare_array：非 canvas 的裸数组
const bareBad = parseBlocks('```chart\n[{"x":1}]\n```');
const bb = bareBad.find((b) => b.kind === "degraded");
check(
  "bare_array → degraded（说明只有 canvas 支持裸数组）",
  bb?.kind === "degraded" &&
    bb.reason === "bare_array" &&
    bb.issues.some((i) => i.includes("canvas")),
  JSON.stringify(bareBad.map((b) => b.kind)),
);

// not_an_object：JSON 标量
const scalarBad = parseBlocks('```table\n"只是一句话"\n```');
const nc = scalarBad.find((b) => b.kind === "degraded");
check(
  "not_an_object → degraded",
  nc?.kind === "degraded" && nc.reason === "not_an_object",
  JSON.stringify(scalarBad.map((b) => b.kind)),
);

// canvas 的裸数组是既有容错，不能反过来变成 degraded
check(
  "canvas 裸数组仍被自动包装（容错优先于降级）",
  parseBlocks('```canvas\n[{"op":"rect","x":1,"y":1,"w":2,"h":2}]\n```').some(
    (b) => b.kind === "canvas",
  ),
);

/* ---- 2. 流式 vs 定稿 ---- */

const brokenFence = '```table\n{"kind":"table","data":[{"a":1,}\n```';
const streaming = parseBlocks(brokenFence, { pending: true });
const finalized = parseBlocks(brokenFence);
check(
  "流式期间坏围栏仍是 pending（骨架屏，不提前报错）",
  streaming.some((b) => b.kind === "pending") &&
    !streaming.some((b) => b.kind === "degraded"),
  streaming.map((b) => b.kind).join(","),
);
check(
  "定稿后同一围栏变 degraded",
  finalized.some((b) => b.kind === "degraded"),
  finalized.map((b) => b.kind).join(","),
);

/* ---- 3. 不重复出块 ---- */

const withProse = parseBlocks(`前言\n\n${brokenFence}\n\n后记`);
const kinds = withProse.map((b) => b.kind).join(",");
check(
  "围栏只被消费一次：markdown + degraded + markdown",
  kinds === "markdown,degraded,markdown",
  kinds,
);
const mdTexts = withProse.map((b) => (b.kind === "markdown" ? b.source : ""));
check(
  "围栏原文只出现在 degraded.source（不再有裸 JSON 的 markdown 块）",
  mdTexts.every((text) => !text.includes('"kind":"table"')),
  mdTexts.join(" | "),
);

/* ---- 4. 引用复用与 id 稳定 ---- */

const again = parseBlocks(`前言\n\n${brokenFence}\n\n后记`);
check(
  "同内容解析两次 → 块引用全部复用（降级块也进缓存）",
  withProse.length === again.length &&
    withProse.every((b, i) => b === again[i]),
);
const degradedIds = new Set(
  withProse.filter((b) => b.kind === "degraded").map((b) => b.id),
);
check(
  "degraded 的 id 由围栏偏移生成（确定性，跨帧稳定）",
  degradedIds.size === 1 && [...degradedIds][0]!.startsWith("blk_degraded_"),
  [...degradedIds].join(","),
);

/* ---- 5. schema 与注册表 ---- */

const one = finalized.find((b) => b.kind === "degraded");
check(
  "degraded 块本身通过 BlockSchema",
  one?.kind === "degraded" && BlockSchema.safeParse(one).success,
);
const spec = getBlock("degraded");
check(
  "注册表登记为 internal（渲染分发在，示例自检与提示词不在）",
  Boolean(spec) && spec!.internal === true && !spec!.example,
);
check(
  "示例自检全绿（internal 块跳过，其它块不受影响）",
  validateBlockExamples().every((r) => r.ok),
  validateBlockExamples()
    .filter((r) => !r.ok)
    .map((r) => `${r.kind}:${r.reason}`)
    .join(","),
);
