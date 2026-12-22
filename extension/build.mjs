/**
 * 扩展构建：清空 dist → 复制静态文件与 Readability.js →（随后由 tsc 编译 TS 到 dist）。
 *
 * 为什么不引 esbuild：扩展的 TS 文件都可由 tsc 直接输出（service worker / popup 为
 * ES Module；extract.ts 无 import/export，编译后是可直接注入的经典脚本）；
 * 少一个构建依赖，产物也更容易审阅。
 * 正文提取脚本由 chrome.scripting.executeScript({ files }) 注入，必须是经典脚本，
 * 所以 Readability.js 直接从 node_modules 复制（与页面端同一版本 0.6.0）。
 */
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, "dist");
const STATIC_FILES = ["manifest.json", "popup.html"];
const READABILITY_JS = join(root, "..", "node_modules", "@mozilla", "readability", "Readability.js");

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
for (const file of STATIC_FILES) {
  cpSync(join(root, file), join(dist, file));
}
cpSync(READABILITY_JS, join(dist, "Readability.js"));
console.log(`[loom] 扩展静态文件已复制到 ${dist}`);
