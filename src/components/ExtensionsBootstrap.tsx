"use client";

import { ensureClientExtensions } from "@/lib/extensions/loader";

/**
 * 客户端扩展层引导器。
 *
 * 在模块求值阶段（而不是 useEffect 里）就完成注册：
 * 这样同一次首屏渲染里 getBlock() 就能拿到完整数据，
 * 不会出现"第一帧显示未注册、第二帧才正常"的闪烁。
 *
 * 之所以要单独存在，是因为 instrumentation.ts 只跑在 Node 进程，
 * 浏览器侧的 Registry 是另一份内存实例。
 */
if (typeof window !== "undefined") {
  ensureClientExtensions();
}

export function ExtensionsBootstrap() {
  return null;
}
