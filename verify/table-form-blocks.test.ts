/**
 * 表格块 + 表单块的自检（纯函数，不需要浏览器 / 数据库）。
 *
 *   npx vitest run verify/table-form-blocks.test.ts
 *
 * 覆盖：
 *   1. ```table / ```form 围栏能被解析成对应块（协议层 id 被重写成偏移 id）
 *   2. 目录：table 是页面积木（进 layout 清单），form 不是
 *   3. 就地编辑：两种块的可编辑属性都不含 kind / id；回写能生效
 *   4. 转工件：table → table 区块；form → 放弃（页面里没有接收方）
 *   5. 提示词里教了模型怎么用
 */
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { editableProps, patchBlockContent } from "../src/lib/chat/block-patch";
import { draftFromBlock } from "../src/lib/artifacts/promote";
import { getBlock } from "../src/lib/extensions/registry";
import { listLayoutBlockEntries } from "../src/lib/chat/block-catalog";
import { zodToFields } from "../src/lib/schema/inspector-fields";
import { buildChatSystemPrompt } from "../src/lib/chat/system-prompt";
import { ensureExtensions } from "../src/lib/extensions/loader";

import { check } from "./_harness";

ensureExtensions();

const tableSrc = [
  "先看明细：",
  "",
  "```table",
  JSON.stringify(
    {
      kind: "table",
      id: "模型自己写的 id",
      title: "方案对比",
      columns: ["方案", "成本", "周期"],
      data: [
        { 方案: "自建", 成本: "高", 周期: "3 个月" },
        { 方案: "采购", 成本: "中", 周期: "2 周" },
      ],
      caption: "成本为一次性投入",
    },
    null,
    2,
  ),
  "```",
  "",
  "结尾。",
].join("\n");

const formSrc = [
  "```form",
  JSON.stringify({
    kind: "form",
    id: "f1",
    title: "先确认几件事",
    fields: [
      { key: "budget", label: "预算", type: "choice", options: ["10 万以内", "10-50 万"] },
      { key: "team", label: "团队规模", type: "number", placeholder: "人数" },
    ],
    submitLabel: "确认",
  }),
  "```",
].join("\n");

// ── 1. 解析 ────────────────────────────────────────────────────
const tableBlocks = parseBlocks(tableSrc);
const table = tableBlocks.find((b) => b.kind === "table");
check("```table 解析成 table 块", Boolean(table), table?.id);
check(
  "表格字段完整",
  (table as { title?: string })?.title === "方案对比" &&
    (table as { data?: unknown[] })?.data?.length === 2 &&
    (table as { caption?: string })?.caption === "成本为一次性投入",
);
check(
  "模型自带的 id 被偏移 id 覆盖",
  table?.id?.startsWith("blk_table_") ?? false,
  table?.id,
);
check(
  "表格前后的文字仍是 markdown 块",
  tableBlocks.filter((b) => b.kind === "markdown").length === 2,
);

const formBlocks = parseBlocks(formSrc);
const form = formBlocks.find((b) => b.kind === "form");
check("```form 解析成 form 块", Boolean(form), form?.id);
check(
  "表单字段解析正确",
  (form as { fields?: Array<{ key: string; type: string }> })?.fields?.[0]?.type ===
    "choice" &&
    (form as { fields?: Array<{ options?: string[] }> })?.fields?.[0]?.options
      ?.length === 2,
);

// 坏 JSON 必须降级而不是炸掉整条消息。
// P3 起失败不再是"退回 markdown 裸 JSON"，而是产出 degraded 提示卡
// （原因 + 原文折叠），正文与它并存。
const broken = parseBlocks('```table\n{"kind":"table","data":[{"a":1,}\n```\n\n正文');
const brokenKinds = broken.map((b) => b.kind).join(",");
const brokenDegraded = broken.find((b) => b.kind === "degraded");
check(
  "坏 JSON 的表格降级为 degraded 提示卡，不影响其余内容",
  brokenKinds === "degraded,markdown" &&
    brokenDegraded?.kind === "degraded" &&
    brokenDegraded.blockKind === "table" &&
    brokenDegraded.reason === "json_parse_failed",
  brokenKinds,
);

// ── 2. 目录 / 区块库：table 是页面积木，form 不是 ───────────────
const kinds = listLayoutBlockEntries().map((e) => e.kind);
check("table 出现在页面积木目录里", kinds.includes("table"), kinds.join(","));
check("form 不出现在页面积木目录里", !kinds.includes("form"));
check(
  "table 是 layout、form 不是",
  getBlock("table")?.category === "layout" &&
    getBlock("form")?.category !== "layout",
  `${getBlock("table")?.category} / ${getBlock("form")?.category}`,
);

// ── 3. 就地编辑 ────────────────────────────────────────────────
for (const block of [table, form]) {
  const props = editableProps(block!) ?? {};
  check(
    `${(block as { kind: string }).kind} 的可编辑属性不含 kind / id`,
    !("kind" in props) && !("id" in props) && Object.keys(props).length > 0,
    Object.keys(props).join(","),
  );
}

const patched = patchBlockContent(tableSrc, table!, { title: "改过的标题" });
check(
  "表格标题能回写并重新解析出来",
  (parseBlocks(patched).find((b) => b.kind === "table") as { title?: string })
    ?.title === "改过的标题",
);

// ── 4. 转工件 ──────────────────────────────────────────────────
const tableDraft = draftFromBlock(table!);
check(
  "table 能转成工件区块",
  tableDraft?.blocks?.[0]?.kind === "table" &&
    !("id" in (tableDraft?.blocks?.[0]?.props as Record<string, unknown>)),
  tableDraft?.name,
);
check("form 不转工件", draftFromBlock(form!) === null);

// ── 5. 提示词 ──────────────────────────────────────────────────
const prompt = buildChatSystemPrompt();
check(
  "提示词里教了 table 与 form",
  prompt.includes("info string 写 table") &&
    prompt.includes("info string 写 form"),
);

// ── 6. 检视器派生出的控件必须是"能改数据"的 ─────────────────────
// data 是"数组 + record"（图表 / 表格的每一行都长这样）。若派生成 array<string>，
// 每一行会被渲染成一个空的单行输入框，一保存数据就没了。
for (const kind of ["chart", "table"]) {
  const dataField = zodToFields(getBlock(kind)!.schema).find(
    (f) => f.key === "data",
  );
  check(
    `${kind} 的 data 派生成按项 JSON 编辑（不是空输入框）`,
    dataField?.kind === "array" && dataField?.itemKind === "json",
    `${dataField?.kind}<${dataField?.itemKind}>`,
  );
}

for (const kind of ["table", "form", "chart"]) {
  const fields = zodToFields(getBlock(kind)!.schema);
  console.log(
    `\n[${kind}] 检视器字段：${fields
      .map(
        (f) =>
          `${f.key}:${f.kind}${f.itemKind ? `<${f.itemKind}>` : ""}${
            f.itemFields?.length ? `(${f.itemFields.map((s) => s.key).join(",")})` : ""
          }`,
      )
      .join("、")}`,
  );
}