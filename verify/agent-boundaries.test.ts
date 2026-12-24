/**
 * Agent 分层边界守卫（评估 P0-1 / 批 1）。
 *
 * 依赖方向：Agent 单向依赖 documents / wiki / context / mcp 等领域模块；
 * 这些模块与 /docs 页面不得反向 import `@/lib/agent/*`（否则又会出现概念环与
 * 页面自拼 Agent 内部口径）。允许的装配点在应用层（`lib/today/*` 等）。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { check } from "./_harness";

const FORBIDDEN_DIRS = [
  "src/lib/documents",
  "src/lib/wiki",
  "src/lib/context",
  "src/lib/mcp",
  "src/app/docs",
];

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

/** 静态 import 指向 Agent 层（裸路径或相对路径 ../agent）。 */
const AGENT_IMPORT_RE = /from\s+["'](?:@\/lib\/agent(?:\/|["'])|(?:\.\.?\/)+agent(?:\/|["']))/;

{
  const violations: string[] = [];
  for (const dir of FORBIDDEN_DIRS) {
    for (const file of listSourceFiles(dir)) {
      const source = readFileSync(file, "utf8");
      if (AGENT_IMPORT_RE.test(source)) violations.push(file);
    }
  }
  check(
    "分层守卫：documents / wiki / context / mcp / app/docs 不得 import @/lib/agent/*",
    violations.length === 0,
    `违规文件：${violations.join("、")}`,
  );
}

/** 工具面拆分后的源码集合（tools.ts + tools/*.ts）。 */
function readToolsSources(): string {
  return [
    "src/lib/agent/tools.ts",
    ...listSourceFiles("src/lib/agent/tools"),
  ]
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
}

check(
  "重复合并守卫：editVisibleDoc / 本地 parseTags / 第二份去重列表不再存在",
  (() => {
    const tools = readToolsSources();
    const precompute = readFileSync("src/lib/agent/precompute.ts", "utf8");
    const cleanup = readFileSync("src/lib/agent/cleanup.ts", "utf8");
    return (
      !tools.includes("function editVisibleDoc") &&
      tools.includes("loadEditableDoc(") &&
      !precompute.includes("function parseTags") &&
      !precompute.includes("function parseStringArray") &&
      precompute.includes('from "@/lib/db-mappers"') &&
      !cleanup.includes("DEDUPE_TASK_KINDS") &&
      cleanup.includes("DEDUPE_KINDS")
    );
  })(),
);

check(
  "scope 接线守卫：precompute 各分支统一走 scopeFilters（含 inboxOnly），不再硬编码取数上限",
  (() => {
    const precompute = readFileSync("src/lib/agent/precompute.ts", "utf8");
    const calls = precompute.match(/scopeFilters\(scope\)/g) ?? [];
    return (
      calls.length >= 5 &&
      !precompute.includes("take: 200") &&
      precompute.includes("budget.scanLimit")
    );
  })(),
);

check(
  "作用域硬过滤守卫（批 5 A8）：读面四个工具都在执行层叠加 task.scope，不靠提示词",
  (() => {
    const read = readFileSync("src/lib/agent/tools/read.ts", "utf8");
    const tools = readToolsSources();
    // list_docs / read_doc / search_docs / get_related 都要有一次作用域调用
    const scopeCalls = (read.match(/taskScopeWhere\(task\)|scopeSearchFilters\(task\.scope/g) ?? [])
      .length;
    return (
      scopeCalls >= 4 &&
      tools.includes("scopeFilters") &&
      tools.includes("scopeSearchFilters")
    );
  })(),
);

check(
  "自定义任务模板守卫（批 5 A8）：一律派生 custom、预算被钳制、模板不开放工具面",
  (() => {
    const api = readFileSync("src/app/api/agent/tasks/route.ts", "utf8");
    const templates = readFileSync("src/lib/agent/user-tasks.ts", "utf8");
    return (
      api.includes('kind: "custom"') &&
      templates.includes("USER_TASK_BUDGET_LIMITS") &&
      templates.includes("clampUserTaskBudget") &&
      !/\btools\s*:/.test(templates)
    );
  })(),
);

check(
  "wiki 首页读模型下沉：页面不再直接查库或 import Agent",
  (() => {
    const page = readFileSync("src/app/docs/wiki/page.tsx", "utf8");
    const home = readFileSync("src/lib/today/wiki-home.ts", "utf8");
    return (
      !page.includes("@/lib/agent") &&
      !page.includes("prisma.") &&
      page.includes('from "@/lib/today/wiki-home"') &&
      home.includes("pickDuplicateBriefProposalIds") &&
      home.includes("isBriefPayload")
    );
  })(),
);
