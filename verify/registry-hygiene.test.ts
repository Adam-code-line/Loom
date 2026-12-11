/**
 * 回归守卫：读 Provider Registry 的服务端代码必须自行 ensureExtensions()。
 *
 * 背景（2026-11-15 实锤的线上故障）：instrumentation 的模块实例与 Route
 * Handler **不共享内存**（见 src/lib/extensions/loader.ts 顶注），每个服务端
 * 入口都要自己引导一次 Registry。当时 /api/chat、/api/models 都调了，唯独
 * 语义生成链路漏了——现象极具迷惑性：模型明明配好了（/api/models 显示
 * configured: true），语义生成却报 no_model，浪费了一轮"是不是 Key 坏了"
 * 的排错。这条守卫让"漏调"在 verify 阶段就红，而不是等用户碰到静默失败。
 *
 * 范围刻意只有 **Provider 读者**（getProvider / listProviders）：
 *   - blocks 读者（getBlock / listBlocks）大多在客户端 bundle，由
 *     ExtensionsBootstrap 统一引导；塞进名单会误伤十几个文件，稀释守卫的信噪比；
 *   - src/extensions/** 是扩展作者区，第二个断言反向锁住"禁止导入 loader"
 *     的循环依赖禁令（见 docs/01-渲染与块管线/故障-扩展入口的循环依赖.md）。
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { check } from "./_harness";

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full.replace(/\\/g, "/"));
  }
  return out;
}

const allSource = walk("src");

/**
 * 只认**真正的 import 语句**（跨行的 import 块也算），注释里提到函数名不算——
 * 实测有两个文件在注释里教人"为什么要 ensure / 为什么不能导 loader"，
 * 字符串包含判定会把它们误伤。
 */
const READER_IMPORT =
  /import\s*\{[^}]*\b(getProvider|listProviders)\b[^}]*\}\s*from\s*["'][^"']*["']/;
const LOADER_IMPORT =
  /\bfrom\s*["'][^"']*extensions\/loader["']|\bimport\(\s*["'][^"']*extensions\/loader["']/;

const providerReadersMissingEnsure = allSource
  .filter(
    (f) =>
      // Registry 自身 / loader / barrel 不在守卫范围（它们是机制本身）。
      !f.startsWith("src/lib/extensions/") &&
      !f.startsWith("src/extensions/") &&
      READER_IMPORT.test(readFileSync(f, "utf8")),
  )
  .filter((f) => !readFileSync(f, "utf8").includes("ensureExtensions"));

check(
  "读 Provider Registry 的每个文件都必须调用 ensureExtensions()（instrumentation 与 Route Handler 不共享模块实例）",
  providerReadersMissingEnsure.length === 0,
  `缺少 ensureExtensions 的文件：${providerReadersMissingEnsure.join(", ") || "（无）"}`,
);

const extensionFilesImportingLoader = allSource
  .filter((f) => f.startsWith("src/extensions/"))
  .filter((f) => LOADER_IMPORT.test(readFileSync(f, "utf8")));

check(
  "src/extensions/** 的扩展文件禁止导入 loader（循环依赖：loader → @/extensions → 扩展 → loader）",
  extensionFilesImportingLoader.length === 0,
  `违规文件：${extensionFilesImportingLoader.join(", ") || "（无）"}`,
);
