/**
 * Prisma Client 生成物自检（`predev` / `prebuild` 钩子）。
 *
 * 为什么需要它：Prisma Client 是**生成物**，不在 lockfile 的保护范围里。
 * `pnpm install/add` 会重建 node_modules，而 `postinstall: prisma generate`
 * 只在 install **完整跑完**时才执行；一旦中途失败（本机有安全删除守卫，
 * 会在 hoist 阶段拦断 pnpm），客户端就退化成空壳，表现为
 * `PrismaClient<PrismaClientOptions, never, DefaultArgs>` 上不存在属性 `document`，
 * 全项目 `prisma.*` 一起爆红。运行时则是一条 500。
 *
 * 这里只做存在性检查：正常时 <50ms，缺失时才花约 4 秒重新生成。
 *
 * 不用自定义 output（把生成物放进 src）的原因记在 `prisma/schema.prisma` 的
 * generator 注释里：实测会让 `next build` 在 Windows + pnpm 下 EPERM。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

const modulesDir = path.join(process.cwd(), "node_modules");

/** 两种布局都要认：非 pnpm 的 `node_modules/.prisma`，以及 pnpm 的包内 `.prisma`。 */
function generatedFile(): string | null {
  const flat = path.join(modulesDir, ".prisma", "client", "index.d.ts");
  if (existsSync(flat)) return flat;

  const pnpmDir = path.join(modulesDir, ".pnpm");
  if (!existsSync(pnpmDir)) return null;

  for (const entry of readdirSync(pnpmDir)) {
    if (!entry.startsWith("@prisma+client@")) continue;
    const candidate = path.join(pnpmDir, entry, "node_modules", ".prisma", "client", "index.d.ts");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

if (generatedFile()) {
  process.exit(0);
}

console.log("[loom] 未找到 Prisma Client 生成物，正在重新生成（约 4 秒）…");

// 不能用 `npx`：Node 20+ 禁止 execFile 直接执行 .cmd/.bat（spawnSync EINVAL）。
// 直接用当前 node 跑 Prisma CLI 的入口文件，跨平台且不依赖 shell。
const prismaCli = path.join(modulesDir, "prisma", "build", "index.js");
if (!existsSync(prismaCli)) {
  console.error("[loom] 找不到 prisma CLI，请先安装依赖，再手动执行 pnpm db:generate。");
  process.exit(1);
}
execFileSync(process.execPath, [prismaCli, "generate"], {
  stdio: "inherit",
  cwd: process.cwd(),
});

if (!generatedFile()) {
  console.error("[loom] 生成后仍未找到 Prisma Client，请检查 prisma/schema.prisma。");
  process.exit(1);
}
