import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

/**
 * Vitest 配置（只服务 `verify/` 下的回归，不参与 Next 的构建）。
 *
 * 两个必须显式配的点，都是"tsx 时代靠别的东西解决"的：
 *
 * 1. **`@/` 别名**：`src/` 内部大量用 Next 的路径别名，tsx 靠根 tsconfig 的
 *    `paths` 认得，Vite 得自己配一遍，否则加载 `src/lib/extensions/loader`
 *    （它 `import "@/extensions"`）就炸。
 * 2. **JSX 自动运行时**：根 tsconfig 的 `jsx` 是 `preserve`（Next 要求），
 *    esbuild 在 preserve 下会退化成经典 JSX → `React is not defined`。
 *    `verify/code-block.ts` 要渲染真实组件，所以这里显式指定——
 *    和 `verify/tsconfig.json` 解决的是同一个问题。
 */
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  // Vite 8 用 oxc 做转换（`esbuild` 选项已废弃，设了会被忽略并打警告），
  // 所以 JSX 要配在这里：automatic = 自动运行时（不用手写 `import React`）。
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    // 只收 `*.test.ts(x)`：于是非回归的脚本（`emit-stats.ts` 是工具、
    // `conversation-save-race.ts` 要真库）不会被当成测试跑。
    // `.tsx` = 组件级回归（`world-session.ui.test.tsx`，自带
    // `@vitest-environment jsdom`，其余文件仍是 node 环境）。
    include: ["verify/**/*.test.ts", "verify/**/*.test.tsx"],
    environment: "node",
    // 默认按 CPU 核数开 worker（本机实测 27 个），全量并发时 pino-pretty 的
    // worker 线程经常抢不到资源，`observability.test.ts` 会偶发空输出。
    // 压到 4 个后全量稳定全绿，总耗时与高并发基本持平。
    maxWorkers: 4,
    // 单个脚本要加载扩展注册表 + 打一堆提示词，比普通单测慢。
    testTimeout: 30_000,
  },
});
