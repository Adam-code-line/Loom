/**
 * MCP 只读出口的守卫（docs/MCP服务端方案.md §7.2）。
 *
 *   npx vitest run verify/mcp-server.test.ts
 *
 * 与 team-collab.test.ts 同口径：纯函数/schema 断言 + 静态扫描，不连库。
 * 真实库行为（可见性拒绝 / 截断 / 反链）归端到端冒烟（pnpm mcp:smoke）。
 * 锁四件事：
 *   1. 三个工具的入参 schema 合法、默认值与上限正确；
 *   2. 只读不变量：工具层没有任何写库调用；
 *   3. 权限与草稿闸：谓词函数被引用、inbox 过滤与拒绝在源码里；
 *   4. stdout 纯净：工具层与脚本无 console.log 调用（stdio 协议信道）。
 */
import { readFileSync } from "node:fs";

import { z } from "zod";

import { check } from "./_harness";
import {
  COMPILED_DOC_KINDS,
  MCP_SEARCH_LIMIT_MAX,
  MCP_TOOLS,
  MCP_TOPICS_LIMIT,
} from "../src/lib/mcp/tools";
import { MAX_READ_CHARS } from "../src/lib/agent/tools";

/* ── 1. 工具面与 schema ───────────────────────────────────── */

check(
  "只读三件套，名字与方案一致",
  JSON.stringify(MCP_TOOLS.map((t) => t.name)) ===
    JSON.stringify(["search_docs", "read_doc", "list_topics"]),
);
check("每个工具都有写给对方模型的 description", MCP_TOOLS.every((t) => t.description.length > 20));

const search = MCP_TOOLS.find((t) => t.name === "search_docs")!;
const read = MCP_TOOLS.find((t) => t.name === "read_doc")!;
const topics = MCP_TOOLS.find((t) => t.name === "list_topics")!;

const searchDefault = search.schema.safeParse({ query: "测试" });
check("search_docs limit 默认 8", searchDefault.success && (searchDefault.data as { limit: number }).limit === 8);
check(
  `search_docs limit 上限 ${MCP_SEARCH_LIMIT_MAX}`,
  !search.schema.safeParse({ query: "x", limit: MCP_SEARCH_LIMIT_MAX + 1 }).success &&
    search.schema.safeParse({ query: "x", limit: MCP_SEARCH_LIMIT_MAX }).success,
);
check("search_docs query 必填", !search.schema.safeParse({}).success);

const readDefault = read.schema.safeParse({ docId: "d1" });
check("read_doc mode 默认 outline（省对方 token）", readDefault.success && (readDefault.data as { mode: string }).mode === "outline");
check("read_doc mode 只认 outline/full", !read.schema.safeParse({ docId: "d1", mode: "summary" }).success);
check("read_doc docId 必填", !read.schema.safeParse({}).success);
check("list_topics 无入参", topics.schema.safeParse({}).success);

// JSON Schema 出口（schema 派生能力守卫）：io=input 时带 default 的字段不必填。
const searchJson = z.toJSONSchema(search.schema, { io: "input" }) as {
  type: string;
  required?: string[];
};
check("search_docs 的 JSON Schema 是 object", searchJson.type === "object");
check(
  "limit 在入参侧可选（default 不被当成必填）",
  !(searchJson.required ?? []).includes("limit") && (searchJson.required ?? []).includes("query"),
);

check(
  "编译知识名单与 context-pack 同源（index/synthesis）",
  JSON.stringify(COMPILED_DOC_KINDS) === JSON.stringify(["index", "synthesis"]) &&
    readFileSync("src/lib/chat/context-pack.ts", "utf8").includes('docKindIn: ["index", "synthesis"]'),
);
check("read_doc 复用 agent 的 MAX_READ_CHARS（20k）", MAX_READ_CHARS === 20_000);
check("topics 上限 50", MCP_TOPICS_LIMIT === 50);

/* ── 2. 只读不变量（静态扫描） ────────────────────────────── */

const toolsSrc = readFileSync("src/lib/mcp/tools.ts", "utf8");
const writeCalls = [".create(", ".createMany(", ".update(", ".updateMany(", ".delete(", ".deleteMany(", ".upsert("];
const foundWrites = writeCalls.filter((w) => toolsSrc.includes(w));
check("工具层零写库调用（只读是硬不变量）", foundWrites.length === 0, `出现写调用：${foundWrites.join("、")}`);
check(
  "工具层只出现 findMany/findFirst 两种读",
  [...toolsSrc.matchAll(/prisma\.\w+\.(\w+)\(/g)].every((m) => ["findMany", "findFirst"].includes(m[1])),
);

/* ── 3. 权限与草稿闸（静态扫描） ──────────────────────────── */

check("工具层引用可见性谓词（docVisibleWhere + loadVisibility）", toolsSrc.includes("docVisibleWhere") && toolsSrc.includes("loadVisibility"));
check("检索固定 inbox: false（草稿不出站）", toolsSrc.includes("inbox: false"));
check("read_doc 对草稿拒绝（doc.inbox 判断）", toolsSrc.includes("doc.inbox"));
check("正文先剥 base64（stripInlineImages）", toolsSrc.includes("stripInlineImages(doc.content)"));
check("反链过可见性（两步查：documentLink → docVisibleWhere）", toolsSrc.includes("documentLink.findMany") && toolsSrc.includes("targetId"));
check("not_found 统一口径（不泄露存在性）", toolsSrc.includes('outcome: "not_found"'));

/* ── 4. stdout 纯净 + 脚本接线（静态扫描） ────────────────── */

const scriptSrc = readFileSync("scripts/mcp-server.ts", "utf8");
check("工具层无 console.log 调用", !/console\.log\(/.test(toolsSrc));
check("脚本无 console.log 调用（重定向赋值除外）", !/console\.log\(/.test(scriptSrc));
check("脚本把 console.log 兜底重定向到 stderr", scriptSrc.includes("console.log ="));
check("日志 sink 装到 stderr", scriptSrc.includes("process.stderr.write"));
check("身份 fail fast：LOOM_MCP_USER 缺失/查无此人 → exit(1)", scriptSrc.includes("LOOM_MCP_USER") && (scriptSrc.match(/process\.exit\(1\)/g) ?? []).length >= 2);
check("env 加载先于应用模块 import（动态 import）", scriptSrc.indexOf("loadEnvFile") < scriptSrc.indexOf('await import("../src/lib/db")'));
check("工具调用打 mcp.tool 事件（含耗时）", scriptSrc.includes('"mcp.tool"') && scriptSrc.includes("ms:"));
check("身份绑定打 mcp.start 事件", scriptSrc.includes('"mcp.start"'));
check("package.json 有 mcp:server 入口", readFileSync("package.json", "utf8").includes('"mcp:server"'));
check(
  "脚本用 McpServer.registerTool（低层 Server 在 SDK 1.32 已弃用）",
  scriptSrc.includes("McpServer") && scriptSrc.includes("registerTool") && !scriptSrc.includes("sdk/server/index.js"),
);
check("每个工具 def 带 shape（registerTool 的 inputSchema 形状）", MCP_TOOLS.every((t) => typeof t.shape === "object"));