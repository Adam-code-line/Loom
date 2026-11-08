/**
 * Next.js instrumentation hook — runs once per server boot, on every runtime.
 * We use it as the entry point to eagerly load Loom's extension registry.
 */
export async function register() {
  // Only run on Node runtime to avoid bundling for the Edge.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // 环境变量启动期校验（docs/上线前准备方案.md §3.1）：
  // 生产环境缺关键变量直接拒绝启动，把"配错环境"的发现时点从
  // 第一次请求提前到进程启动。
  try {
    const { assertEnv } = await import("./src/lib/env");
    assertEnv();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err instanceof Error ? err.message : err);
    throw err; // 让启动明确失败，而不是带着坏配置继续跑
  }

  // 注意：这个钩子的模块实例与 Route Handler 不共享，因此它只是"尽早就绪"的优化，
  // 真正的保证来自每个服务端入口自己调用的 ensureExtensions()。
  const { ensureExtensions } = await import("./src/lib/extensions/loader");
  try {
    ensureExtensions();
    // eslint-disable-next-line no-console
    console.info("[loom] extension registry loaded");
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[loom] failed to load extensions:", err);
  }

  // 装上服务端的事件输出层（pino / dev 行内格式 / 全关，取决于环境变量）。
  // 这里是**唯一的装配点**：调用点与事件语义一概不知下游是谁。
  // （sink 存在 globalThis 上，所以这份模块实例的"不共享"不影响它生效。）
  try {
    const { installSink } = await import("./src/lib/observability");
    const { pinoSinkFromEnv } = await import("./src/lib/observability-pino");
    installSink(pinoSinkFromEnv());
  } catch (err) {
    // 装不上就退回默认 console sink —— 观测失败不能拖累启动。
    // eslint-disable-next-line no-console
    console.error("[loom] failed to install log sink:", err);
  }
}
