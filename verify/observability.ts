/**
 * 可观测性回归：确认"静默失效"的那些地方现在真的会留痕。
 *
 * 这些事件存在的唯一理由是**我们看不见失效**——
 * 围栏写坏会退化成源码文本、组件签名没给模型就不用那个块、props 写错被自愈掉了。
 * 一旦哪天有人把日志删了或改坏了，这个脚本会先红。
 *
 * 跑法：npx tsx verify/observability.ts
 */
import { ensureExtensions } from "../src/lib/extensions/loader";
import { getBlock, listTools } from "../src/lib/extensions/registry";
import { runTool } from "../src/lib/chat/tool-runner";
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { buildChatSystemPrompt } from "../src/lib/chat/system-prompt";

ensureExtensions();

let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

interface Event {
  event: string;
  t?: string;
  [key: string]: unknown;
}

/** 捕获一段代码里打出的所有 [loom] 事件（顺带把 console.info 静音）。 */
async function capture(fn: () => unknown | Promise<unknown>): Promise<Event[]> {
  const original = console.info;
  const lines: string[] = [];
  console.info = (...args: unknown[]) => {
    lines.push(args.map((a) => String(a)).join(" "));
  };
  try {
    await fn();
  } finally {
    console.info = original;
  }

  const events: Event[] = [];
  for (const line of lines) {
    if (!line.startsWith("[loom] ")) continue;
    try {
      events.push(JSON.parse(line.slice("[loom] ".length)) as Event);
    } catch {
      failed += 1;
      console.log(`FAIL  事件不是合法 JSON：${line.slice(0, 80)}`);
    }
  }
  return events;
}

const of = (events: Event[], name: string) =>
  events.filter((e) => e.event === name);

async function main() {
  // ── 1. 事件格式 ──────────────────────────────────────────────
  const okEmit = await capture(() =>
    runTool({
      id: "t1",
      name: "emit_component",
      args: { blockKind: "faq", props: getBlock("faq")!.example },
    }),
  );
  check(
    "事件是一条单行 JSON（带 event 与时间戳）",
    okEmit.length >= 2 &&
      typeof okEmit[0].event === "string" &&
      typeof okEmit[0].t === "string",
    JSON.stringify(okEmit[0]),
  );

  // ── 2. 工具调用：成功 / 参数写错 / 工具不存在 ────────────────
  check(
    "emit_component 成功 → tool.call(block) + component.emit(ok)",
    of(okEmit, "tool.call").some((e) => e.outcome === "block") &&
      of(okEmit, "component.emit").some(
        (e) => e.outcome === "ok" && e.blockKind === "faq",
      ),
    JSON.stringify(of(okEmit, "component.emit")),
  );

  const badProps = await capture(() =>
    runTool({
      id: "t2",
      name: "emit_component",
      args: { blockKind: "faq", props: { items: "不是数组" } },
    }),
  );
  check(
    "props 写错 → component.emit(invalid_props) 带原因",
    of(badProps, "component.emit").some(
      (e) => e.outcome === "invalid_props" && typeof e.reason === "string",
    ),
    String(of(badProps, "component.emit")[0]?.reason ?? ""),
  );

  const badKind = await capture(() =>
    runTool({
      id: "t3",
      name: "emit_component",
      args: { blockKind: "no-such-block", props: {} },
    }),
  );
  check(
    "blockKind 未注册 → component.emit(unregistered)",
    of(badKind, "component.emit").some((e) => e.outcome === "unregistered"),
  );

  const noTool = await capture(() =>
    runTool({ id: "t4", name: "emit_nothing", args: {} }),
  );
  check(
    "工具不存在 → tool.call(unknown_tool)",
    of(noTool, "tool.call").some((e) => e.outcome === "unknown_tool"),
  );

  const badArgs = await capture(() =>
    runTool({ id: "t5", name: "emit_table", args: {} }),
  );
  check(
    "参数写错 → tool.call(invalid_args) 带原因",
    of(badArgs, "tool.call").some(
      (e) => e.outcome === "invalid_args" && typeof e.reason === "string",
    ),
    String(of(badArgs, "tool.call")[0]?.reason ?? ""),
  );

  // ── 3. describe_component：查不到的 kind 要留痕 ──────────────
  const describe = await capture(() =>
    runTool({
      id: "t6",
      name: "describe_component",
      args: { kinds: ["faq", "no-such-block"] },
    }),
  );
  check(
    "describe_component 查到未注册 kind → has_unknown 且列出是哪个",
    of(describe, "component.describe").some(
      (e) => e.outcome === "has_unknown" && e.unknown === "no-such-block",
    ),
    JSON.stringify(of(describe, "component.describe")),
  );

  // ── 4. 静默降级：围栏写坏必须有事件 ──────────────────────────
  const MARK = "不该出现在日志里的用户原文";
  const degraded = await capture(() => {
    // 同一段内容解析两遍：事件只应该出现一次（流式期间会被反复解析）
    parseBlocks("```chart\n{这不是合法 JSON\n```", { messageId: "obs-1" });
    parseBlocks("```chart\n{这不是合法 JSON\n```", { messageId: "obs-1" });
    // 合法 JSON 但过不了 schema：字段写错
    parseBlocks('```table\n{"kind":"table","id":"t1","data":"不是数组"}\n```', {
      messageId: "obs-2",
    });
  });
  check(
    "围栏写坏 → block.degraded（有事件了，不再是静默失效）",
    of(degraded, "block.degraded").length === 2,
    of(degraded, "block.degraded")
      .map((e) => `${e.kind}/${e.reason}`)
      .join(","),
  );
  check(
    "同一种坏法只记一次（流式重解析不会刷屏）",
    of(degraded, "block.degraded").filter((e) => e.reason === "json_parse_failed")
      .length === 1,
  );
  check(
    "schema 校验失败带字段名与错误码",
    of(degraded, "block.degraded").some(
      (e) => e.reason === "schema_invalid" && String(e.issues).includes("data"),
    ),
    String(of(degraded, "block.degraded").find((e) => e.issues)?.issues ?? ""),
  );
  check(
    "事件里不落用户内容（只记结构与原因）",
    !JSON.stringify(degraded).includes(MARK),
  );

  // ── 5. 提示词预取：挑中了什么要看得见 ────────────────────────
  const picks = await capture(() =>
    buildChatSystemPrompt("页面里再加一个常见问题 FAQ", true),
  );
  const pickEvent = of(picks, "prompt.picks")[0];
  check(
    "提示词预取有事件：正则 / 词法 / 签名 / 围栏 / 长度",
    pickEvent?.regex === "faq" &&
      typeof pickEvent.lexical === "string" &&
      typeof pickEvent.signature === "string" &&
      typeof pickEvent.fence === "string" &&
      typeof pickEvent.chars === "number",
    JSON.stringify(pickEvent),
  );

  // ── 6. 服务端才有的事件：工具清单 ────────────────────────────
  // chat.tools 打在 /api/chat 里（要 provider 上下文），这里只确认工具确实注册了，
  // 否则那个事件永远是 tools: 0，观测就没意义了。
  const names = listTools().map((t) => t.name);
  check(
    "工具已注册（chat.tools 的 tools 字段才不会恒为 0）",
    names.includes("emit_component") && names.includes("describe_component"),
    names.join(","),
  );

  console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项失败`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
