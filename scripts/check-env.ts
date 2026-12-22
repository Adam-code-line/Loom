/**
 * `.env` 静态校验 CLI（部署规范化 §4.10）：
 *
 *   pnpm env:check -- <文件路径>       # 默认检查当前目录 .env
 *
 * 两层检查：
 *   1. 纯文本格式：每行 KEY=VALUE、结尾换行、粘行、重复 key（src/lib/env-file.ts）；
 *   2. 生产必需项：复用 src/lib/env.ts 的 assertEnv()（不另写一套口径）。
 *
 * 输出只含变量名与问题描述，绝不回显任何值。
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { extractEnvKeys, parseEnvFile } from "../src/lib/env-file";

function templateKeys(): Set<string> {
  const template = path.join(process.cwd(), ".env.local.example");
  if (!existsSync(template)) return new Set();
  return new Set(extractEnvKeys(readFileSync(template, "utf8")));
}

async function productionRequirementProblems(entries: Record<string, string>): Promise<string[]> {
  // Next 把 process.env.NODE_ENV 声明成只读，这里走可写视图做临时切换。
  const env = process.env as Record<string, string | undefined>;
  const savedEnv = env.NODE_ENV;
  const saved: Record<string, string | undefined> = {};
  env.NODE_ENV = "production";
  for (const [k, v] of Object.entries(entries)) {
    saved[k] = env[k];
    env[k] = v;
  }
  const problems: string[] = [];
  try {
    // NODE_ENV 必须先置为 production，env.ts 的 IS_PROD 在模块加载期固化。
    const { assertEnv } = await import("../src/lib/env");
    assertEnv();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const bullets = msg
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("- "))
      .map((l) => l.slice(2).trim());
    problems.push(...(bullets.length > 0 ? bullets : [msg]));
  } finally {
    env.NODE_ENV = savedEnv;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
  return problems;
}

async function main(): Promise<void> {
  const file = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? ".env";
  const full = path.resolve(process.cwd(), file);
  if (!existsSync(full)) {
    console.error(`[loom][env-check] 找不到文件：${full}`);
    process.exit(1);
  }

  const raw = readFileSync(full, "utf8");
  const knownKeys = new Set([...templateKeys(), ...extractEnvKeys(raw)]);
  const result = parseEnvFile(raw, { knownKeys });
  const required = await productionRequirementProblems(result.entries);

  const problems = [...result.problems, ...required];
  const warnings = result.warnings;

  console.log(`[loom][env-check] 检查文件：${full}`);
  if (warnings.length > 0) {
    console.warn("[loom][env-check] 警告：");
    for (const w of warnings) console.warn(`  - ${w}`);
  }
  if (problems.length > 0) {
    console.error("[loom][env-check] 发现问题（拒绝通过）：");
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(
    `[loom][env-check] 通过：${Object.keys(result.entries).length} 个变量，格式与生产必需项均正常`,
  );
}

main().catch((err) => {
  console.error(`[loom][env-check] 执行失败：${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
