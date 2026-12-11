/**
 * 可编辑面（editSchema / edit 插槽）的回归（docs/01-渲染与块管线/块编辑方案.md §3，P1）。
 *
 *   npx vitest run verify/edit-schema.test.ts
 *
 * 锁三件事：
 *   1. scene3d 的编辑面只有正交字段——position/params/animation/controls
 *      等耦合字段永不进表单（改了也没用/会改坏几何关系，结构走追问）；
 *   2. canvas 挂了自定义编辑器（标注列表）——面板会走 edit 分支而不是
 *      把 ops 退化成 JSON textarea；
 *   3. chart/table 没有 editSchema——数据本来就是用户的，编辑面 = 全量。
 *
 * 全部是纯数据断言（zodToFields / registry），不需要渲染。
 */
import { ensureExtensions } from "../src/lib/extensions/loader";
import { getBlock } from "../src/lib/extensions/registry";
import { zodToFields } from "../src/lib/schema/inspector-fields";

import { check } from "./_harness";

ensureExtensions();

/* ── 1. scene3d：编辑面收窄 ─────────────────────────────────── */
const scene3d = getBlock("scene3d");
check("scene3d 声明了 editSchema", Boolean(scene3d?.editSchema));
check("scene3d 声明了 editHint（追问引导）", typeof scene3d?.editHint === "string");

const sceneFields = scene3d?.editSchema
  ? zodToFields(scene3d.editSchema)
  : [];
check(
  "编辑面顶层只有 caption + objects",
  JSON.stringify(sceneFields.map((f) => f.key).sort()) ===
    JSON.stringify(["caption", "objects"]),
  sceneFields.map((f) => f.key).join(","),
);

const objectsField = sceneFields.find((f) => f.key === "objects");
const itemKeys = (objectsField?.itemFields ?? []).map((f) => f.key).sort();
check(
  "objects 条目只有正交字段（name/color/scale/opacity/wireframe）",
  JSON.stringify(itemKeys) ===
    JSON.stringify(["color", "name", "opacity", "scale", "wireframe"]),
  itemKeys.join(","),
);
check(
  "objects 条目不含 geometry / position / params / animation / solid",
  !itemKeys.some((k) =>
    ["geometry", "position", "params", "animation", "solid"].includes(k),
  ),
);

/* ── 2. canvas：自定义编辑器接管 ─────────────────────────────── */
const canvas = getBlock("canvas");
check("canvas 声明了自定义编辑器（edit 插槽）", typeof canvas?.edit === "function");
check("canvas 声明了 editHint（追问引导）", typeof canvas?.editHint === "string");

/* ── 3. chart / table：不收窄，编辑面 = 全量 ────────────────── */
const chart = getBlock("chart");
check("chart 未声明 editSchema（data 是用户的，全量可编）", !chart?.editSchema);
check(
  "chart 的表单仍含 data",
  zodToFields(chart!.schema).some((f) => f.key === "data"),
);
const table = getBlock("table");
check("table 未声明 editSchema", !table?.editSchema);
check(
  "table 的表单仍含 data",
  zodToFields(table!.schema).some((f) => f.key === "data"),
);
