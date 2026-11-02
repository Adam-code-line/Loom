/**
 * 任务 3（块由工具产出）自检：纯逻辑，不需要真实 API Key。
 *
 *   npx tsx verify/tool-blocks.ts
 *
 * 覆盖：
 *   1. 工具已注册，且参数能转成给模型的 JSON Schema
 *   2. 工具执行 → 块；参数写错 → 回传一段能让模型自愈的错误（而不是抛错）
 *   3. 服务端产出的围栏一定能被解析成块（手写最常见的三类失误在这里不会发生）
 *   4. 端到端：演示 Provider 模拟一次工具调用 → 执行 → 围栏 → 解析成表格块
 */
import { ensureExtensions } from "../src/lib/extensions/loader";
import { getBlock, getTool, listTools } from "../src/lib/extensions/registry";
import { zodToJsonSchema } from "../src/lib/schema/zod-json-schema";
import { serializeBlockFence } from "../src/lib/chat/block-fence";
import { runTool } from "../src/lib/chat/tool-runner";
import {
  isGatewayRejection,
  isToolsRejected,
  rememberToolsRejected,
  resetToolsRejected,
} from "../src/lib/chat/tool-gate";
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { getProvider } from "../src/lib/extensions/registry";

// 演示 Provider 只在"没配真实 Key"时注册；import 一下确保它在。
import "../src/extensions/providers/demo";

ensureExtensions();

let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

// ── 1. 工具注册 + JSON Schema ──────────────────────────────────
const names = listTools().map((t) => t.name);
check(
  "三个 emit_* 工具已注册",
  ["emit_chart", "emit_table", "emit_form"].every((n) => names.includes(n)),
  names.join(","),
);

const tableTool = getTool("emit_table")!;
const schema = zodToJsonSchema(tableTool.parameters) as {
  type: string;
  properties: Record<string, { type?: string; items?: { type?: string } }>;
  required?: string[];
};
check("emit_table 参数是 object", schema.type === "object");
check(
  "data 列出来了，且是数组",
  schema.properties?.data?.type === "array",
  JSON.stringify(schema.properties?.data),
);
check(
  "columns 是字符串数组",
  schema.properties?.columns?.type === "array" &&
    schema.properties.columns.items?.type === "string",
);
check(
  "必填只有 data（title / columns 可选）",
  JSON.stringify(schema.required) === JSON.stringify(["data"]),
  JSON.stringify(schema.required),
);

// ── 2. 执行：成功出块，失败回传错误 ─────────────────────────────
async function main() {
  const ok = await runTool({
    id: "c1",
    name: "emit_table",
    args: {
      title: "方案对比",
      data: [{ 方案: "自建", 成本: "高" }],
    },
  });
  check(
    "参数正确 → 产出 table 块",
    "block" in ok && ok.block.kind === "table",
    "block" in ok ? ok.block.kind : ok.text,
  );

  const bad = await runTool({
    id: "c2",
    name: "emit_table",
    args: { title: "没有 data" },
  });
  check(
    "参数写错 → 回传错误文本而不是抛错（给模型自愈的机会）",
    "text" in bad && bad.text.includes("参数校验失败"),
    "text" in bad ? bad.text.slice(0, 60) : "",
  );

  const missing = await runTool({ id: "c3", name: "emit_unknown", args: {} });
  check("未注册的工具 → 回传说明", "text" in missing);

  // ── 2b. 组件块的两个新工具（策略 Phase 1）───────────────────
  const componentTools = listTools().map((t) => t.name);
  check(
    "describe_component / emit_component 已注册",
    ["describe_component", "emit_component"].every((n) =>
      componentTools.includes(n),
    ),
    componentTools.join(","),
  );

  const describeSchema = zodToJsonSchema(
    getTool("describe_component")!.parameters,
  ) as { properties?: Record<string, { type?: string }>; required?: string[] };
  check(
    "describe_component 参数是对象且 kinds 是数组",
    describeSchema.properties?.kinds?.type === "array",
    JSON.stringify(describeSchema.required),
  );

  const doc = await runTool({
    id: "d1",
    name: "describe_component",
    args: { kinds: ["faq"] },
  });
  check(
    "describe_component 返回签名 + 能直接抄的示例",
    "text" in doc &&
      doc.text.includes("props：") &&
      doc.text.includes('"blockKind":"faq"'),
    "text" in doc ? doc.text.slice(0, 80) : "",
  );

  const docUnknown = await runTool({
    id: "d2",
    name: "describe_component",
    args: { kinds: ["no-such-block"] },
  });
  check(
    "describe_component 对未注册 kind 回传「未注册 + 清单」",
    "text" in docUnknown && docUnknown.text.includes("未注册"),
  );

  const faqExample = getBlock("faq")?.example as
    | Record<string, unknown>
    | undefined;
  const okComponent = await runTool({
    id: "d3",
    name: "emit_component",
    args: { blockKind: "faq", props: faqExample ?? { items: [] } },
  });
  check(
    "emit_component 参数正确 → 产出 component 块",
    "block" in okComponent && okComponent.block.kind === "component",
    "block" in okComponent ? JSON.stringify(okComponent.block.payload) : "",
  );

  const badProps = await runTool({
    id: "d4",
    name: "emit_component",
    args: { blockKind: "faq", props: { items: "不是数组" } },
  });
  check(
    "emit_component props 写错 → 回传校验失败（模型可自愈）",
    "text" in badProps && badProps.text.includes("校验失败"),
    "text" in badProps ? badProps.text.slice(0, 60) : "",
  );

  const badKind = await runTool({
    id: "d5",
    name: "emit_component",
    args: { blockKind: "no-such-block", props: {} },
  });
  check(
    "emit_component blockKind 未注册 → 回传未注册",
    "text" in badKind && badKind.text.includes("未注册的组件"),
  );

  if ("block" in okComponent) {
    const componentFence = serializeBlockFence(
      okComponent.block.kind,
      okComponent.block.payload,
    );
    const parsedComponent = parseBlocks(`前面一句话。${componentFence}`);
    const component = parsedComponent.find((b) => b.kind === "component") as
      | { blockKind?: string }
      | undefined;
    check(
      "服务端产出的 component 围栏能解析成块，且 blockKind 正确",
      component?.blockKind === "faq",
      component?.blockKind,
    );
  }

  // ── 3. 围栏一定能被解析 ──────────────────────────────────────
  const fence = serializeBlockFence("table", {
    title: "方案对比",
    data: [{ 方案: "自建", 成本: "高" }],
  });
  const parsed = parseBlocks(`前面一句话。${fence}后面一句话。`);
  const block = parsed.find((b) => b.kind === "table") as
    | { title?: string; data?: unknown[] }
    | undefined;
  check(
    "服务端生成的围栏解析成 table 块（kind / id 齐全）",
    Boolean(block) && block?.data?.length === 1,
    block?.title,
  );
  check(
    "围栏前后的文字各自成 markdown 块",
    parsed.filter((b) => b.kind === "markdown").length === 2,
  );

  // ── 4. 端到端：演示 Provider 模拟一次工具调用 ────────────────
  const demo = getProvider("demo");
  if (!demo) {
    // 配了真实 Key 时演示 Provider 不注册，这一项跳过而不是判失败。
    console.log("\nSKIP  演示 Provider 未注册（已配置真实模型），跳过端到端检查");
  } else {
    const toolDefs = ["emit_chart", "emit_table", "emit_form"].map((name) => ({
      name,
      description: "",
      parameters: zodToJsonSchema(getTool(name)!.parameters),
    }));

    let text = "";
    const calls: Array<{ id: string; name: string; args: unknown }> = [];
    for await (const chunk of await demo.streamChat({
      model: "demo-showcase",
      messages: [{ role: "user", content: "演示" }],
      tools: toolDefs,
    })) {
      text += chunk.delta ?? "";
      if (chunk.toolCall) calls.push(chunk.toolCall);
    }

    check(
      "演示 Provider 吐出了一次 emit_table 调用",
      calls.length === 1 && calls[0].name === "emit_table",
      calls.map((c) => c.name).join(","),
    );

    const result = await runTool(calls[0]);
    check("这次调用能产出块", "block" in result);

    if ("block" in result) {
      const full =
        text +
        serializeBlockFence(result.block.kind, result.block.payload);
      const blocks = parseBlocks(full);
      check(
        "端到端：文字 + 工具产出的表格块",
        blocks.some((b) => b.kind === "table") &&
          blocks.filter((b) => b.kind === "chart").length === 1,
        blocks.map((b) => b.kind).join(","),
      );
    }
  }

  // ── 5. 自定义网关：工具开关 + "被拒过就别再撞一次"的记忆 ──────
  // 自定义网关背后是谁我们探测不到（内置厂家的能力写在 defaultModels 里），
  // 所以"支不支持工具"由用户声明：CUSTOM_OPENAI_SUPPORTS_TOOLS=1 才给 emit_*。
  const custom = getProvider("custom-openai-compatible");
  process.env.CUSTOM_OPENAI_MODELS = "qwen-max,glm-4";

  delete process.env.CUSTOM_OPENAI_SUPPORTS_TOOLS;
  const noDeclare = (await custom?.listModels()) ?? [];
  check(
    "自定义网关默认**不带**工具（宁可让模型手写围栏）",
    noDeclare.length > 0 && noDeclare.every((m) => m.supportsTools !== true),
    JSON.stringify(noDeclare[0]),
  );

  process.env.CUSTOM_OPENAI_SUPPORTS_TOOLS = "1";
  const declared = (await custom?.listModels()) ?? [];
  check(
    "CUSTOM_OPENAI_SUPPORTS_TOOLS=1 → 自定义模型声明 supportsTools",
    declared.length > 0 && declared.every((m) => m.supportsTools === true),
    JSON.stringify(declared[0]),
  );

  // 开关只该影响自定义网关。内置厂家的能力**写死在 defaultModels 里**、
  // 而且不配 modelEnv（所以压根走不到读开关的那条分支）——这里是守这个隔离：
  // 哪天有人给内置 provider 也加了 modelEnv，这条会立刻红。
  const builtinIds = ["openai", "deepseek", "google", "anthropic"];
  const builtinFlags = async () =>
    JSON.stringify(
      await Promise.all(
        builtinIds.map(async (id) => [
          id,
          ((await getProvider(id)?.listModels()) ?? []).map((m) => m.supportsTools),
        ]),
      ),
    );

  const withSwitchOn = await builtinFlags();
  delete process.env.CUSTOM_OPENAI_SUPPORTS_TOOLS;
  const withSwitchOff = await builtinFlags();
  process.env.CUSTOM_OPENAI_SUPPORTS_TOOLS = "1";
  check(
    "内置模型的 supportsTools 不受这个开关影响（开 / 关完全一致）",
    withSwitchOn === withSwitchOff && withSwitchOn.includes("true"),
    withSwitchOn === withSwitchOff ? "一致" : `${withSwitchOn} vs ${withSwitchOff}`,
  );

  resetToolsRejected();
  check("没被拒过时，按声明带工具", !isToolsRejected("custom-openai-compatible", "qwen-max"));
  check(
    "400 = 网关不接受请求形状，值得记住",
    isGatewayRejection(new Error("[x] 聊天流请求失败：HTTP 400 ...")),
  );
  check(
    "500 / 网络错误不算（不能因为抖一下就永久关掉工具）",
    !isGatewayRejection(new Error("[x] 聊天流请求失败：HTTP 503 ...")),
  );

  rememberToolsRejected("custom-openai-compatible", "qwen-max");
  check(
    "拒过一次之后记住了：下一个请求不再白撞一次 400",
    isToolsRejected("custom-openai-compatible", "qwen-max"),
  );
  check(
    "记忆按 provider + model 分开（别的模型不受连坐）",
    !isToolsRejected("custom-openai-compatible", "glm-4"),
  );
  resetToolsRejected();
  delete process.env.CUSTOM_OPENAI_SUPPORTS_TOOLS;
  delete process.env.CUSTOM_OPENAI_MODELS;

  console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项失败`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
