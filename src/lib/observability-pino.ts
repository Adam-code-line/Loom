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
  /**
   * 同步写（pino.destination 的 sync）：默认 false（缓冲异步，服务端常驻进程无所谓）。
   * 短命进程（如 scripts/wiki-lint.ts 体检脚本）必须开 true——进程一退出
   * 缓冲区里没刷的行就丢了。
   */
  sync?: boolean;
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
    ? pino(
        config,
        pino.destination({
          dest: options.file,
          mkdir: true,
          append: true,
          sync: options.sync ?? false,
        }),
      )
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
 * 开发时看的一行（**零依赖**版本）。
 *
 * `LOOM_LOG_PRETTY=1` 走的是 pino-pretty（见 `createPrettySink`）；这一版是给
 * "不想起 worker 线程"或"部署环境没装 devDependencies"的场景留的：
 * `LOOM_LOG_PRETTY=plain` 时用它。输出是纯文本（TTY 下带颜色）：
 *
 *   [loom] 03:22:37 WARN  block.degraded turn=abc123 kind=chart reason=...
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

/* ------------------------------ dev 的 pino-pretty ------------------------------ */

/**
 * 开发时的彩色输出：pino + pino-pretty transport。
 *
 * transport 走 **worker 线程**（pino 的实现如此），所以它只该在开发/排查时用，
 * 别在生产长期开着。
 *
 * 两个调过的细节：
 *   - `messageKey: "event"` 要传给 **pino-pretty**（不是 pino 的 messageKey）：
 *     传对了，事件名才会显示在标题行（`INFO: component.emit`）；
 *     传错地方，标题是空的、事件名被当成普通字段再打一遍。
 *   - **不要**在这里覆盖 timestamp：pino-pretty 的 `translateTime` 认的是 pino
 *     默认的 `time` 字段，改成自定义的 `t` 之后时间就没了。
 *     JSON 那条路才需要统一的 `t` 字段名。
 *
 * @param options.destination 输出目标的文件描述符（默认 1 = stdout）。
 *   允许传 fd 是为了能被测试端到端验证（写到临时文件再读回来）；
 *   正常用不需要传。
 */
export function createPrettySink(options: {
  level?: LogLevel | "silent";
  destination?: number;
} = {}): LogSink {
  const logger = pino(
    // base: undefined = 不要 pid / hostname；时间交给 pino 默认的 time 字段。
    { level: options.level ?? "debug", base: undefined },
    pino.transport({
      target: "pino-pretty",
      options: {
        colorize: true,
        translateTime: "HH:MM:ss",
        messageKey: "event",
        ignore: "v",
        destination: options.destination ?? 1,
      },
    }),
  );

  return (record) => {
    logger[record.level](toPayload(record));
  };
}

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

  const level = parseLevel(process.env.LOOM_LOG_LEVEL);
  // 1 = pino-pretty（彩色、折叠字段，走 worker 线程）；
  // plain = 零依赖的那一行（不起 worker，适合没装 devDependencies 的环境）。
  if (process.env.LOOM_LOG_PRETTY === "1") {
    return createPrettySink(level ? { level } : {});
  }
  if (process.env.LOOM_LOG_PRETTY === "plain") return prettySink;

  return createPinoSink({
    // 默认 info：生产要的是"异常可见"，正常路径（debug）不该落盘。
    level: parseLevel(process.env.LOOM_LOG_LEVEL) ?? "info",
    file: process.env.LOOM_LOG_FILE,
  });
}

/** schema 版本，顺手导出，方便 sink 之外的地方核对。 */
export const SINK_SCHEMA_VERSION = EVENT_SCHEMA_VERSION;
