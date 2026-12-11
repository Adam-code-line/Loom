/**
 * component 块委托编辑的回归（docs/01-渲染与块管线/块编辑方案.md §3，P1 补充）。
 *
 *   npx vitest run verify/component-edit.test.ts
 *
 * 锁四件事：
 *   1. editableProps 对 component 返回**外层结构**（blockKind + props）——
 *      旧实现返回内层 payload，面板按外层 key 取值全落空，表现为
 *      "Block Kind 空、Props null"（数据没丢，是取错了层）；
 *   2. 未注册的组件**不给编辑入口**（editableProps → null）：渲染都是
 *      占位卡，改 props 没有意义；
 *   3. editValidate（闸 ③）：props 必须过**目标块的全量 schema**——
 *      component 产出 schema 的 props 是 z.record(z.any())，拦不住会写坏
 *      内层的值；报错键约定 `props.${field}`，与委托编辑器的展示位对齐；
 *   4. componentSpec 确实挂了委托编辑器与追加校验（面板走 edit 分支）。
 *
 * 全部是纯数据断言（editableProps / validateComponentDraft / registry），
 * 不需要渲染。
 */
import { ensureExtensions } from "../src/lib/extensions/loader";
import { getBlock } from "../src/lib/extensions/registry";
import { editableProps } from "../src/lib/chat/block-patch";
import {
  ComponentBlockEditor,
  validateComponentDraft,
} from "../src/components/render/ComponentBlockEditor";

import { check } from "./_harness";

ensureExtensions();

/** 构造一个最小 component 块（解析产物形状，绕开 ParsedBlock 的联合类型）。 */
function componentBlock(blockKind: unknown, props: unknown) {
  return {
    kind: "component",
    id: "blk_component_0",
    blockKind,
    props,
  };
}

/* ── 1. editableProps：外层结构 ─────────────────────────────── */
const outer = editableProps(
  componentBlock("canvas", { width: 640, height: 360, ops: [] }) as never,
) as Record<string, unknown> | null;
check("component 的可编辑属性是外层结构（含 blockKind）", outer?.blockKind === "canvas");
check(
  "外层结构的 props 就是内层 payload（原样保留）",
  JSON.stringify(outer?.props) === JSON.stringify({ width: 640, height: 360, ops: [] }),
);

/* ── 2. 未注册组件：不给编辑入口 ───────────────────────────── */
check(
  "blockKind 未注册 → editableProps 返回 null（不显示编辑按钮）",
  editableProps(componentBlock("no-such-block", {}) as never) === null,
);
check(
  "blockKind 为空串 → editableProps 返回 null",
  editableProps(componentBlock("", {}) as never) === null,
);

/* ── 3. editValidate：目标块全量 schema 兜底 ────────────────── */
check(
  "合法 props（canvas 全量 schema 可过）→ null",
  validateComponentDraft({
    blockKind: "canvas",
    props: { width: 640, height: 360, ops: [{ op: "text", x: 1, y: 2, text: "hi" }] },
  }) === null,
);
const bad = validateComponentDraft({
  blockKind: "canvas",
  props: { width: 640, height: 360, ops: "不是数组" },
});
check("props 写坏内层（ops 非数组）→ 被目标块 schema 拦下", bad !== null);
check("报错键约定 props.${field}（与委托编辑器展示位对齐）", Boolean(bad && bad["props.ops"]));
check(
  "props 缺必填字段（ops 缺失）→ 也拦（保存的是完整 payload，不是 diff）",
  validateComponentDraft({ blockKind: "canvas", props: { width: 640 } }) !== null,
);
const unregistered = validateComponentDraft({ blockKind: "nope", props: {} });
check("blockKind 未注册 → 报错落在 blockKind 键上", Boolean(unregistered?.blockKind));

/* ── 4. 委托编辑确实挂上了 ─────────────────────────────────── */
const spec = getBlock("component");
check("componentSpec.edit = ComponentBlockEditor", spec?.edit === ComponentBlockEditor);
check(
  "componentSpec.editValidate = validateComponentDraft",
  spec?.editValidate === validateComponentDraft,
);
