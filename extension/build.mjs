/**
 * 扩展构建：清空 dist → 复制静态文件 →（随后由 tsc 编译 TS 到 dist）。
 *
 * 为什么不引 esbuild：v1 只有三个 TS 文件与一个静态页，tsc 输出 ES Module
 * 即可被 MV3 service worker（type: module）与 popup（type=module）直接加载；
 * 少一个构建依赖，产物也更容易审阅。
 */
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, "dist");
const STATIC_FILES = ["manifest.json", "popup.html"];

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
for (const file of STATIC_FILES) {
  cpSync(join(root, file), join(dist, file));
}
console.log(`[loom] 扩展静态文件已复制到 ${dist}`);
