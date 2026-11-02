/**
 * 可观测性的**服务端输出层**：pino sink。
 *
 * 只在这里 import pino —— 门面层（`observability.ts`）保持零依赖，
 * 于是客户端 bundle 绝不会把它拖进来（本文件只在服务端被 import）。
 *
 * 用它自带的四件事，正好都是"手写不划算"的：
 *   - 级别过滤（生产只留 info+，正常路径的 debug 不落盘）
 *   - 时间戳与 JSON 序列化（不用自己拼）
 *   - **路径级 redact**：就算有人手滑往事件里塞了 `props`，落盘前也是 `[Redacted]`
 *   - `destination`：一行配置就落文件
 *
 * 环境变量：
 *
 *   LOOM_LOG_LEVEL=info|debug|warn|error   # pino 的级别门槛（默认 info）
 *   LOOM_LOG_FILE=./logs/loom.log          # 可选，落盘（自动建目录、追加写）
 *   LOOM_LOG_PRETTY=1                      # 开发时用人类可读的一行（不引依赖）
 *   LOOM_LOG=0                             # 全关
 *
 * 注意跟门面层的分工：门面层也读 `LOOM_LOG_LEVEL`，默认 debug（= 全给）；
 * 这里默认 info。两条闸门叠加后的效果是：**不配任何环境变量时，生产只留 info+**。
 */

import pino from "pino";

import {
  EVENT_SCHEMA_VERSION,
  type EventRecord,
  type LogLevel,
  type LogSink,
} from "./observability";

/**
 * redact 的字段路径（第二道防线）。
 *
 * 第一道是门面层的 `pickScalars()`（只留标量）+ "只记结构不记内容"的约定。
 * 这里兜的是**标量也可能是内容**的情况：万一有人传了 `text: "用户说的话"`。
 */
const REDACT_PATHS = [
  "props",
  "payload",
  "body",
  "content",
  "text",
  "snippet",
  "messages",
  "message",
  "delta",
  "ctx.conversationId",
];

export interface PinoSinkOptions {
  /** pino 的级别门槛，默认 info。 */
  level?: LogLevel | "silent";
  /** 落盘路径；不传则走 stdout。 */
  file?: string;
}

/** 把 EventRecord 摊平成 pino 的对象（t 由 pino 的 timestamp 生成，保持 schema 一致）。 */
function toPayload(record: EventRecord): Record<string, unknown> {
  return {
    v: record.v,
    event: record.event,
    ...(record.ctx ? { ctx: record.ctx } : {}),
    ...record.fields,
  };
}

export function createPinoSink(options: PinoSinkOptions = {}): LogSink {
  const config: pino.LoggerOptions = {
    level: options.level ?? "info",
    base: { service: "loom" },
    redact: { paths: REDACT_PATHS, censor: "[Redacted]" },
    // 自己生成 ISO 时间戳并沿用 `t` 这个字段名：让 pino 与默认 console sink
    // 输出的 schema 完全一致，不用按后端分别解析。
    timestamp: () => `,"t":"${new Date().toISOString()}"`,
  };

  const logger = options.file
    ? pino(config, pino.destination({ dest: options.file, mkdir: true, append: true }))
    : pino(config);

  return (record) => {
    // 级别过滤交给 pino（它比我们的字符串比较更懂 "silent" 之类的取值）。
    logger[record.level](toPayload(record));
  };
}

/* ------------------------------ dev 的人类可读格式 ------------------------------ */

const COLORS: Record<LogLevel, string> = {
  debug: "\x1b[90m", // 灰
  info: "\x1b[36m", // 青
  warn: "\x1b[33m", // 黄
  error: "\x1b[31m", // 红
};
const RESET = "\x1b[0m";

/**
 * 开发时看的一行。
 *
 * 没有用 pino-pretty：它装不上（本机环境的批量删除保护拦了 symlink），
 * 而且我们需要的只是"扫一眼"——一行里能看到 级别 / 事件 / 关键字段 / 哪一轮 就够，
 * 不值得为此多一个依赖。等哪天要真·pretty（多行、折叠对象）再换。
 */
export const prettySink: LogSink = (record) => {
  const time = record.t.slice(11, 19);
  const level = record.level.toUpperCase().padEnd(5);
  const ctx = record.ctx?.turnId ? ` turn=${record.ctx.turnId}` : "";
  const fields = Object.entries(record.fields)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
  const line = `[loom] ${time} ${level} ${record.event}${ctx} ${fields}`;
  process.stdout.write(
    process.stdout.isTTY ? `${COLORS[record.level]}${line}${RESET}\n` : `${line}\n`,
  );
};

/* ------------------------------ 从环境变量装配 ------------------------------ */

function parseLevel(raw: string | undefined): LogLevel | "silent" | undefined {
  switch (raw?.toLowerCase()) {
    case "debug":
    case "info":
    case "warn":
    case "error":
    case "silent":
      return raw.toLowerCase() as LogLevel | "silent";
    default:
      return undefined;
  }
}

/**
 * 按环境变量装配服务端 sink。
 *
 * 返回的永远是可用函数：`LOOM_LOG=0` 时是空实现（而不是靠"不安装"来关——
 * 门面层默认是 console sink，不装就等于退回 console）。
 */
export function pinoSinkFromEnv(): LogSink {
  if (process.env.LOOM_LOG === "0") return () => {};

  if (process.env.LOOM_LOG_PRETTY === "1") return prettySink;

  return createPinoSink({
    // 默认 info：生产要的是"异常可见"，正常路径（debug）不该落盘。
    level: parseLevel(process.env.LOOM_LOG_LEVEL) ?? "info",
    file: process.env.LOOM_LOG_FILE,
  });
}

/** schema 版本，顺手导出，方便 sink 之外的地方核对。 */
export const SINK_SCHEMA_VERSION = EVENT_SCHEMA_VERSION;
