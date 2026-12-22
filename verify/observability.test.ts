/**
 * 可观测性回归：确认"静默失效"的那些地方现在真的会留痕。
 *
 * 这些事件存在的唯一理由是**我们看不见失效**——
 * 围栏写坏会退化成源码文本、组件签名没给模型就不用那个块、props 写错被自愈掉了。
 * 一旦哪天有人把日志删了或改坏了，这个脚本会先红。
 *
 * 跑法：npx vitest run verify/observability.test.ts
 */
import { closeSync, openSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { ensureExtensions } from "../src/lib/extensions/loader";
import { getBlock, listTools } from "../src/lib/extensions/registry";
import { runTool } from "../src/lib/chat/tool-runner";
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { buildChatSystemPrompt } from "../src/lib/chat/system-prompt";
import {
  installSink,
  installTurnStore,
  logEvent,
  resetSink,
  withTurnContext,
  type EventRecord,
  type LogSink,
} from "../src/lib/observability";
import { ensureTurnStore } from "../src/lib/observability-node";
import {
  createPinoSink,
  createPrettySink,
  prettySink,
  pinoSinkFromEnv,
} from "../src/lib/observability-pino";

import { check, withEnv } from "./_harness";

ensureExtensions();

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
      // 原来这里自己维护 failed 计数；现在交给 check —— 每条不合法的行都是一条断言。
      check("事件是合法 JSON", false, line.slice(0, 80));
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

  // ── 6. turn 上下文：一条事件要能归属到某一轮 ─────────────────
  // 以前 tool.call 里只有 provider / model，出问题时只能靠时间戳猜是哪一轮。
  // 现在 /api/chat 把整轮包进 withTurnContext，同一轮的事件自动带同一个 turnId。
  ensureTurnStore();
  const turnId = "turn-abc";
  const ctxEvents = await capture(() =>
    withTurnContext(
      { turnId, providerId: "openai", model: "gpt-4o" },
      () =>
        runTool({
          id: "t7",
          name: "emit_component",
          args: { blockKind: "faq", props: getBlock("faq")!.example },
        }),
    ),
  );
  const toolCall = of(ctxEvents, "tool.call")[0];
  check(
    "turn 上下文里的事件自动带 turnId（不用每个调用点手传）",
    (toolCall?.ctx as { turnId?: string })?.turnId === turnId,
    JSON.stringify(toolCall?.ctx ?? null),
  );
  check(
    "上下文里嵌套更深的工具事件（component.emit）也在同一轮",
    of(ctxEvents, "component.emit").every(
      (e) => (e.ctx as { turnId?: string })?.turnId === turnId,
    ),
  );

  // 客户端那条路：压根没有 ALS，withTurnContext 要退化成"直接执行"，不能炸。
  installTurnStore(null);
  const clientish = await capture(() =>
    withTurnContext({ turnId: "ignored" }, () =>
      logEvent("tool.call", { outcome: "text" }),
    ),
  );
  ensureTurnStore(); // 装回去，后面的断言还要用
  check(
    "没装 store 时 withTurnContext 退化成直接执行（客户端路径不炸）",
    clientish.length === 1 && !("ctx" in (clientish[0] ?? {})),
    JSON.stringify(clientish[0] ?? null),
  );

  // 没装上下文时（客户端 / 未初始化）不能炸，事件照打、只是没有 ctx
  const noCtx = await capture(() =>
    runTool({ id: "t8", name: "emit_nothing", args: {} }),
  );
  check(
    "没有 turn 上下文时事件照打（不抛错，只是没有 ctx）",
    of(noCtx, "tool.call").length === 1 && !("ctx" in (of(noCtx, "tool.call")[0] ?? {})),
  );

  // ── 7. 级别：正常路径 debug、偏差 warn、炸了 error ────────────
  check(
    "component.emit 成功 = info（核心成功率指标要留着）",
    of(okEmit, "component.emit")[0]?.level === "info",
    String(of(okEmit, "component.emit")[0]?.level),
  );
  check(
    "block.degraded = warn（静默失效的唯一信号）",
    of(degraded, "block.degraded").every((e) => e.level === "warn"),
  );
  check(
    "tool.call 参数写错 = warn",
    of(badArgs, "tool.call")[0]?.level === "warn",
    String(of(badArgs, "tool.call")[0]?.level),
  );
  check(
    "prompt.picks = debug（量大，只在排查时看）",
    pickEvent?.level === "debug",
    String(pickEvent?.level),
  );

  // 旧 ?space= 被忽略（索引即分区 D7）：降级必须留痕，否则用户看不出链接为什么失效。
  const wikiFallback = await capture(() =>
    logEvent("wiki.query", { surface: "home", reason: "space_retired" }),
  );
  check(
    "wiki.query 旧参数降级 = warn",
    of(wikiFallback, "wiki.query")[0]?.level === "warn",
    String(of(wikiFallback, "wiki.query")[0]?.level),
  );

  // ── 8. schema 版本 ───────────────────────────────────────────
  check(
    "事件带 schema 版本 v:1（将来改字段靠它兼容）",
    okEmit.every((e) => e.v === 1),
    String(okEmit[0]?.v),
  );

  // ── 9. 换 sink：不动调用点就能换后端（P1 接 pino 的前提）──────
  const records: EventRecord[] = [];
  installSink((r) => records.push(r));
  const sinkEvents = await capture(() =>
    runTool({
      id: "t9",
      name: "emit_component",
      args: { blockKind: "faq", props: getBlock("faq")!.example },
    }),
  );
  resetSink();
  check(
    "装了 sink 之后事件走它（控制台不再刷）",
    sinkEvents.length === 0 && records.length >= 2,
    `console=${sinkEvents.length} sink=${records.length}`,
  );
  check(
    "sink 拿到的是结构化记录（level / event / fields 分开）",
    records.some(
      (r) => r.event === "component.emit" && r.level === "info" && r.fields.outcome === "ok",
    ),
    JSON.stringify(records[0] ?? null),
  );

  // ── 10. 级别门槛：LOOM_LOG_LEVEL 能抬起来 ────────────────────
  // 原来这里手写 `const before = process.env.X` 再写回——`before` 为 undefined 时
  // 会被 Node 强转成字符串 "undefined"（真值），"没配"就变成了"配了个垃圾值"。
  const filtered = await withEnv({ LOOM_LOG_LEVEL: "warn" }, () =>
    capture(() => {
      logEvent("prompt.picks", { regex: "faq" }); // debug，应被丢掉
      logEvent("block.degraded", { kind: "chart", reason: "x" }); // warn，应保留
    }),
  );
  check(
    "LOOM_LOG_LEVEL=warn 时 debug 事件被过滤、warn 保留",
    filtered.length === 1 && filtered[0].event === "block.degraded",
    filtered.map((e) => e.event).join(","),
  );

  // ── 11. 服务端才有的事件：工具清单 ────────────────────────────
  // chat.tools 打在 /api/chat 里（要 provider 上下文），这里只确认工具确实注册了，
  // 否则那个事件永远是 tools: 0，观测就没意义了。
  const names = listTools().map((t) => t.name);
  check(
    "工具已注册（chat.tools 的 tools 字段才不会恒为 0）",
    names.includes("emit_component") && names.includes("describe_component"),
    names.join(","),
  );

  // ── 12. P1：服务端 pino 输出层 ───────────────────────────────
  // pino 落盘是异步的（sonic-boom 带缓冲），读之前给它一点时间。
  const flush = () => new Promise((r) => setTimeout(r, 200));
  const tmpLog = path.join(os.tmpdir(), `loom-verify-${Date.now()}.log`);

  installSink(createPinoSink({ file: tmpLog, level: "debug" }));
  withTurnContext({ turnId: "pino-turn" }, () => {
    logEvent("component.emit", { blockKind: "faq", outcome: "ok" });
    // text 是被 redact 的路径之一：就算有人手滑塞了内容，落盘前也要被挡住。
    logEvent("tool.call", { tool: "x", outcome: "error", text: "用户的私密内容" });
  });
  resetSink();
  await flush();
  const lines = (await readFile(tmpLog, "utf8")).trim().split("\n").filter(Boolean);
  await unlink(tmpLog).catch(() => {});

  const parsed = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  check(
    "pino sink 一条一行 JSON，且 schema 与 console sink 一致（t / v / event）",
    parsed.length === 2 &&
      parsed.every((r) => typeof r.t === "string" && r.v === 1 && typeof r.event === "string"),
    `${parsed.length} 行`,
  );
  check(
    "pino 输出里 turn 上下文仍在（换后端不影响排查方式）",
    parsed.some((r) => (r.ctx as { turnId?: string })?.turnId === "pino-turn"),
  );
  check(
    "pino redact 兜住了内容：text 被抹掉，原文不在日志里",
    parsed.some((r) => r.text === "[Redacted]") &&
      !lines.some((l) => l.includes("用户的私密内容")),
    lines[1]?.slice(0, 120),
  );

  // 级别过滤交给 pino：默认 info 时 debug 事件不该落盘
  const warnLog = path.join(os.tmpdir(), `loom-verify-warn-${Date.now()}.log`);
  installSink(createPinoSink({ file: warnLog, level: "warn" }));
  logEvent("prompt.picks", { regex: "faq" }); // debug，应被 pino 丢掉
  logEvent("block.degraded", { kind: "chart", reason: "bad" }); // warn，应留下
  resetSink();
  await flush();
  const warnLines = (await readFile(warnLog, "utf8")).trim().split("\n").filter(Boolean);
  await unlink(warnLog).catch(() => {});
  check(
    "pino 的级别过滤生效：level=warn 时只剩 warn 事件",
    warnLines.length === 1 && warnLines[0].includes("block.degraded"),
    warnLines.join(" | "),
  );

  // ── 13. 环境变量装配（instrumentation 里用的就是它）────────────
  const envs = (): LogSink => pinoSinkFromEnv();

  const off = await withEnv({ LOOM_LOG: "0" }, async () => {
    installSink(pinoSinkFromEnv());
    const events = await capture(() => logEvent("tool.call", { outcome: "text" }));
    resetSink();
    return events;
  });
  check("LOOM_LOG=0 时全关（而不是退回 console 刷屏）", off.length === 0);

  const plain = withEnv({ LOOM_LOG: "1", LOOM_LOG_PRETTY: "plain" }, envs);
  check("LOOM_LOG_PRETTY=plain 时装的是零依赖行内格式", plain === prettySink);

  // pino-pretty 那条路：走 worker 线程，用 fd 把输出接到临时文件上验证。
  const prettyOut = await withEnv({ LOOM_LOG: "1", LOOM_LOG_PRETTY: "1" }, async () => {
    const log = path.join(os.tmpdir(), `loom-pretty-${Date.now()}.log`);
    const fd = openSync(log, "w");
    // 持有 sink 引用到轮询结束：`resetSink()` 只清 globalThis，
    // 全量并发时 GC 可能在 transport 刷盘前回收它，导致输出为空。
    const pretty = createPrettySink({ destination: fd });
    installSink(pretty);
    withTurnContext({ turnId: "pretty-turn" }, () => {
      logEvent("component.emit", { blockKind: "faq", outcome: "ok" });
      logEvent("block.degraded", { kind: "chart", reason: "json_parse_failed" });
    });
    resetSink();
    // pino-pretty 走 worker 线程，启动 + 写回比落盘慢；并发跑全量时
    // 固定 800ms 偶发不够，这里按内容轮询，最多等 5s。
    const deadline = Date.now() + 5_000;
    let out = "";
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
      out = await readFile(log, "utf8").catch(() => "");
      if (out.includes("block.degraded")) break;
    }
    closeSync(fd);
    await unlink(log).catch(() => {});
    void pretty;
    return out;
  });
  check(
    "LOOM_LOG_PRETTY=1（pino-pretty）：事件名当标题、字段折叠、turn 仍在",
    prettyOut.includes("component.emit") &&
      prettyOut.includes("pretty-turn") &&
      prettyOut.includes("block.degraded"),
    prettyOut.replace(/\[\d+m/g, "").split("\n")[1] ?? "(空)",
  );

  // 没配 LOOM_LOG_*：两个变量都必须是"不存在"（而不是空串），所以传 undefined。
  const fromEnv = withEnv({ LOOM_LOG_PRETTY: undefined, LOOM_LOG_FILE: undefined }, envs);
  check("没配 LOOM_LOG_* 时装的是 pino sink（默认 info）", fromEnv !== prettySink);

  // dev 行内格式：一行人能扫懂（级别 / 事件 / 字段 / 哪一轮），不是 JSON
  const written: string[] = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((s: string) => {
    written.push(s);
    return true;
  }) as typeof process.stdout.write;
  prettySink({
    v: 1,
    t: new Date().toISOString(),
    level: "warn",
    event: "block.degraded",
    ctx: { turnId: "abc123" },
    fields: { kind: "chart", reason: "json_parse_failed" },
  });
  process.stdout.write = origWrite;
  const prettyLine = written.join("");
  check(
    "dev 行内格式：一句人话，带级别 / 事件 / 字段 / turn",
    prettyLine.includes("WARN") &&
      prettyLine.includes("block.degraded") &&
      prettyLine.includes("reason=json_parse_failed") &&
      prettyLine.includes("turn=abc123") &&
      !prettyLine.trim().startsWith("{"),
    prettyLine.trim().slice(0, 100),
  );

  // sink 必须装在 globalThis 上：instrumentation 与 route handler 不共享模块实例，
  // 装在模块变量里会"装了等于没装"。
  const probe: LogSink = () => {};
  installSink(probe);
  check(
    "sink 装在 globalThis 上（跨模块实例可见，instrumentation 装了才真的生效）",
    (globalThis as { __loomSink?: LogSink }).__loomSink === probe,
  );
  resetSink();

  // ── 14. 虚拟形象素材预加载（交互优化 I1）───────────────────────
  const preloadWarn = await capture(() =>
    logEvent("mascot.preload", { outcome: "partial", assetCount: 6, failed: 1 }),
  );
  const preloadOk = await capture(() =>
    logEvent("mascot.preload", { outcome: "ok", assetCount: 6, failed: 0 }),
  );
  check(
    "mascot.preload：部分失败升到 warn，成功保持 debug",
    of(preloadWarn, "mascot.preload").some((e) => e.level === "warn" && e.failed === 1) &&
      of(preloadOk, "mascot.preload").some((e) => e.level === "debug" && e.outcome === "ok"),
    JSON.stringify(of(preloadWarn, "mascot.preload")),
  );

  }

await main();
