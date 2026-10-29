/**
 * 任务 5b（扩展包机制）自检：纯逻辑，不需要 API Key。
 *
 *   npx tsx verify/packs.ts
 *
 * 覆盖：
 *   1. 内置包已声明且生效
 *   2. 缺能力的包降级，并且**说清缺什么**（不是静默失效）
 *   3. 降级时包里的东西确实没被注册（工具不出现在清单里）
 *   4. 能力补齐后同一个包能激活
 *   5. 显式禁用（LOOM_DISABLE_PACKS）与注册抛错，也各自留下原因
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ensureExtensions } from "../src/lib/extensions/loader";
import {
  getPack,
  listCapabilities,
  listPacks,
  listTools,
  registerPack,
  registryStats,
  setCapabilities,
} from "../src/lib/extensions/registry";
import type { ExtensionPack } from "../src/lib/extensions/types";

// barrel 入口本身也要 import 一次：它必须在**不触发 loader 副作用**的前提下可用，
// 否则扩展文件写 `import { registerPack } from "@/lib/extensions"` 就会成环。
// 详见 docs/故障-扩展入口的循环依赖.md。
import * as barrel from "../src/lib/extensions";

ensureExtensions();

let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

// ── 1. 内置包 ──────────────────────────────────────────────────
const core = getPack("loom-core");
check(
  "内置包已声明且生效",
  core?.active === true && core.source === "builtin",
  `${core?.name} ${core?.version}`,
);

// ── 2. 缺能力 → 降级，并说清原因 ────────────────────────────────
console.log(`\n当前能力：${listCapabilities().join(",") || "（无）"}`);
console.log(`注册表：${JSON.stringify(registryStats())}`);
const vision = getPack("example-vision-pack");
check(
  "需要 vision 的示例包默认降级",
  vision?.active === false,
  vision?.reason,
);
check(
  "降级原因写明了缺哪个能力",
  Boolean(vision?.reason?.includes("vision")),
  vision?.reason,
);

// ── 3. 降级 = 真的没注册 ────────────────────────────────────────
check(
  "降级后包里的工具不在清单里",
  !listTools().some((t) => t.name === "describe_image"),
  listTools()
    .map((t) => t.name)
    .join(","),
);

// ── 4. 补齐能力 → 同一个包能激活 ────────────────────────────────
let registered = 0;
const probe: ExtensionPack = {
  id: "probe-pack",
  name: "探针包",
  version: "0.0.1",
  requires: ["vision"],
  register() {
    registered += 1;
  },
};

setCapabilities(["network", "storage", "tools"]);
const off = registerPack(probe);
check("缺能力时：不激活，register 根本没被调用", off.active === false && registered === 0, off.reason);

setCapabilities(["network", "storage", "tools", "vision"]);
const on = registerPack(probe);
check("能力补齐时：激活，且 register 被调用", on.active === true && registered === 1);

// ── 5. 禁用与注册抛错也各自留原因 ───────────────────────────────
process.env.LOOM_DISABLE_PACKS = "probe-pack";
const banned = registerPack(probe);
check(
  "显式禁用的包：不激活并说明是被禁用的",
  banned.active === false && (banned.reason ?? "").includes("禁用"),
  banned.reason,
);
delete process.env.LOOM_DISABLE_PACKS;

const boom = registerPack({
  id: "boom-pack",
  name: "会炸的包",
  version: "0.0.1",
  register() {
    throw new Error("示例异常");
  },
});
check(
  "register 抛错：不激活并带上异常信息（不让一个包带走整个扩展层）",
  boom.active === false && (boom.reason ?? "").includes("示例异常"),
  boom.reason,
);

// ── 6. 循环依赖守卫 ────────────────────────────────────────────
// 这次线上故障（`Cannot read properties of undefined (reading 'registerPack')`）
// 就是因为扩展入口 barrel 把 loader 也导了出去。断言住这两条，下次有人改回去会立刻红。
check(
  "扩展入口 barrel 能给出 registerPack（不是 undefined）",
  typeof barrel.registerPack === "function",
  typeof barrel.registerPack,
);
check(
  "扩展入口 barrel 不导出 loader（否则扩展文件会把它拉进循环）",
  !("loadExtensions" in barrel) && !("ensureExtensions" in barrel),
);

// 静态扫描：扩展目录里不允许出现对 loader 的导入
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}
const offending = walk(join(__dirname, "..", "src", "extensions"))
  .filter((f) => /\.tsx?$/.test(f))
  .filter((f) => /from\s+["']@\/lib\/extensions\/loader["']/.test(readFileSync(f, "utf8")));
check("src/extensions 下没有文件导入 loader", offending.length === 0, offending.join(","));

console.log(`\n包列表：${listPacks().map((p) => `${p.id}${p.active ? "" : `(${p.reason})`}`).join("、")}`);
console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
