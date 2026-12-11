import { defineConfig, mergeConfig } from "vitest/config";

import base from "./vitest.config";

/**
 * 默认回归（`pnpm verify`）：排除 3D / 世界块 / 画布这组重型契约。
 *
 * 这些测试本身仍然有效，只是对应功能已冻结（玩法层 2026-11-16 下线，
 * 3D 源码此后无实质改动），没必要让每次日常回归都背上它们。
 * 改 scene3d / LiveRoom / Canvas 前跑 `pnpm verify:3d`；
 * 发版前用 `pnpm verify:all` 跑全量。
 */
export const SCENE3D_TESTS = [
  "verify/scene3d-blocks.test.ts",
  "verify/world-session.test.ts",
  "verify/world-session.ui.test.tsx",
  "verify/canvas-op-editor.test.ts",
  "verify/canvas-color.test.ts",
];

export default mergeConfig(
  base,
  defineConfig({
    test: {
      exclude: ["**/node_modules/**", ...SCENE3D_TESTS],
    },
  }),
);
