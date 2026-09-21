/**
 * Next.js instrumentation hook — runs once per server boot, on every runtime.
 * We use it as the entry point to eagerly load Loom's extension registry.
 */
export async function register() {
  // Only run on Node runtime to avoid bundling for the Edge.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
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
}
