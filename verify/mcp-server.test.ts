/**
 * MCP 只读出口的守卫（docs/05-对话与Agent/MCP服务端方案.md §7.2）。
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
  MCP_INSTRUCTIONS,
  MCP_SEARCH_LIMIT_MAX,
  MCP_TOOLS,
  MCP_TOPICS_LIMIT,
} from "../src/lib/mcp/tools";
import { MAX_READ_CHARS } from "../src/lib/documents/read";
import { mcpToolDefs } from "../src/lib/mcp/server";
import {
  MCP_TOKEN_PREFIX,
  generateToken,
  hashToken,
  normalizeScopes,
  parseScopes,
  tokenPrefix,
  type McpScope,
} from "../src/lib/mcp/tokens";
import {
  MCP_WRITE_ENV,
  MCP_WRITE_TOOLS,
  mcpWriteEnabled,
} from "../src/lib/mcp/write-tools";
import { ingestExternalId } from "../src/lib/inbox/ingest";

/* ── 1. 工具面与 schema ───────────────────────────────────── */

check(
  "只读工具面与方案一致（三件套 + P1 四个读工具 + P2 list_images）",
  JSON.stringify(MCP_TOOLS.map((t) => t.name)) ===
    JSON.stringify([
      "search_docs",
      "read_doc",
      "list_topics",
      "get_context",
      "get_topic",
      "get_related",
      "list_docs",
      "list_images",
    ]),
);
check("每个工具都有写给对方模型的 description", MCP_TOOLS.every((t) => t.description.length > 20));

const search = MCP_TOOLS.find((t) => t.name === "search_docs")!;
const read = MCP_TOOLS.find((t) => t.name === "read_doc")!;
const topics = MCP_TOOLS.find((t) => t.name === "list_topics")!;
const context = MCP_TOOLS.find((t) => t.name === "get_context")!;
const topic = MCP_TOOLS.find((t) => t.name === "get_topic")!;
const related = MCP_TOOLS.find((t) => t.name === "get_related")!;
const docs = MCP_TOOLS.find((t) => t.name === "list_docs")!;

const searchDefault = search.schema.safeParse({ query: "测试" });
check("search_docs limit 默认 8", searchDefault.success && (searchDefault.data as { limit: number }).limit === 8);
check(
  "search_docs offset 默认 0 / scope 默认 all",
  searchDefault.success &&
    (searchDefault.data as { offset: number; scope: string }).offset === 0 &&
    (searchDefault.data as { offset: number; scope: string }).scope === "all",
);
check(
  "search_docs scope 只认 all/topic",
  !search.schema.safeParse({ query: "x", scope: "doc" }).success &&
    search.schema.safeParse({ query: "x", scope: "topic" }).success,
);
check(
  "search_docs updatedAfter 只认 YYYY-MM-DD",
  !search.schema.safeParse({ query: "x", updatedAfter: "2026/12/07" }).success &&
    search.schema.safeParse({ query: "x", updatedAfter: "2026-12-07" }).success,
);
check(
  `search_docs limit 上限 ${MCP_SEARCH_LIMIT_MAX}`,
  !search.schema.safeParse({ query: "x", limit: MCP_SEARCH_LIMIT_MAX + 1 }).success &&
    search.schema.safeParse({ query: "x", limit: MCP_SEARCH_LIMIT_MAX }).success,
);
check("search_docs query 必填", !search.schema.safeParse({}).success);

const readDefault = read.schema.safeParse({ docId: "d1" });
check("read_doc mode 默认 outline（省对方 token）", readDefault.success && (readDefault.data as { mode: string }).mode === "outline");
check(
  "read_doc mode 认 outline/summary/full（与 Agent 工具面对齐）",
  read.schema.safeParse({ docId: "d1", mode: "outline" }).success &&
    read.schema.safeParse({ docId: "d1", mode: "summary" }).success &&
    read.schema.safeParse({ docId: "d1", mode: "full" }).success &&
    !read.schema.safeParse({ docId: "d1", mode: "raw" }).success,
);
check(
  "read_doc offset 用于 full 续读（非负整数 / 缺省可选）",
  read.schema.safeParse({ docId: "d1", mode: "full", offset: 0 }).success &&
    !read.schema.safeParse({ docId: "d1", offset: -1 }).success &&
    !read.schema.safeParse({ docId: "d1", offset: 1.5 }).success,
);
check("read_doc docId 必填", !read.schema.safeParse({}).success);

const topicsDefault = topics.schema.safeParse({});
check(
  "list_topics 支持 offset/limit 分页（默认 0 / 50，上限 50）",
  topicsDefault.success &&
    (topicsDefault.data as { offset: number; limit: number }).offset === 0 &&
    (topicsDefault.data as { offset: number; limit: number }).limit === MCP_TOPICS_LIMIT &&
    !topics.schema.safeParse({ limit: MCP_TOPICS_LIMIT + 1 }).success,
);

check("get_context query 必填、maxChars 限 2000–12000", !context.schema.safeParse({}).success &&
  context.schema.safeParse({ query: "x", maxChars: 2_000 }).success &&
  context.schema.safeParse({ query: "x", maxChars: 12_000 }).success &&
  !context.schema.safeParse({ query: "x", maxChars: 1_999 }).success &&
  !context.schema.safeParse({ query: "x", maxChars: 12_001 }).success);
check("get_context maxChars 可省略（用默认预算）", context.schema.safeParse({ query: "x" }).success);

check(
  "get_topic docId/title 二选一",
  topic.schema.safeParse({ docId: "d1" }).success &&
    topic.schema.safeParse({ title: "主题" }).success &&
    !topic.schema.safeParse({}).success,
);
check(
  "get_related limit 默认 5、上限 10",
  (related.schema.safeParse({ docId: "d1" }).data as { limit: number }).limit === 5 &&
    related.schema.safeParse({ docId: "d1", limit: 10 }).success &&
    !related.schema.safeParse({ docId: "d1", limit: 11 }).success,
);
check(
  "list_docs limit 默认 10、上限 20",
  (docs.schema.safeParse({}).data as { limit: number }).limit === 10 &&
    docs.schema.safeParse({ limit: 20 }).success &&
    !docs.schema.safeParse({ limit: 21 }).success,
);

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
  "编译知识名单收敛到 documents/taxonomy.ts（tools 与 retrieval/pack 同源）",
  JSON.stringify(COMPILED_DOC_KINDS) === JSON.stringify(["index", "synthesis"]) &&
    readFileSync("src/lib/documents/taxonomy.ts", "utf8").includes(
      "COMPILED_DOC_KINDS = [INDEX_DOC_KIND, TOPIC_DOC_KIND]",
    ) &&
    readFileSync("src/lib/mcp/tools.ts", "utf8").includes('from "@/lib/documents/taxonomy"') &&
    readFileSync("src/lib/retrieval/pack.ts", "utf8").includes(
      'from "@/lib/documents/taxonomy"',
    ),
);
check("read_doc 复用文档阅读口径的 MAX_READ_CHARS（20k）", MAX_READ_CHARS === 20_000);
check(
  "read_doc 反链复用 loadBacklinks，不再自己拼 documentLink 查询",
  readFileSync("src/lib/mcp/tools.ts", "utf8").includes("loadBacklinks(") &&
    !readFileSync("src/lib/mcp/tools.ts", "utf8").includes("documentLink.findMany"),
);
check("topics 上限 50", MCP_TOPICS_LIMIT === 50);

/* ── 1b. 协议化输出（outputSchema / annotations / instructions） ── */

const toolsSrc = readFileSync("src/lib/mcp/tools.ts", "utf8");

check(
  "每个工具都声明 outputShape（structuredContent 校验）",
  MCP_TOOLS.every((t) => typeof t.outputShape === "object" && Object.keys(t.outputShape).length > 0),
);
check(
  "只读工具标注 readOnlyHint（客户端可安全重试/并发）",
  MCP_TOOLS.every((t) => t.annotations.readOnlyHint && !t.annotations.destructiveHint),
);
check(
  "instructions 写清调用顺序与不可信内容口径",
  MCP_INSTRUCTIONS.includes("list_topics") &&
    MCP_INSTRUCTIONS.includes("read_doc") &&
    MCP_INSTRUCTIONS.includes("不可信") &&
    MCP_INSTRUCTIONS.includes("草稿"),
);
check(
  "成功结果同时产出 text 与 data（structuredContent 与文本同源）",
  toolsSrc.includes("function ok(data: Record<string, unknown>)") &&
    toolsSrc.includes("text: JSON.stringify(data), data"),
);

/* ── 2. 只读不变量（静态扫描） ────────────────────────────── */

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
check(
  "反链走 loadBacklinks（阅读页与 MCP 同一口径）",
  toolsSrc.includes("loadBacklinks(") &&
    readFileSync("src/lib/documents/backlinks.ts", "utf8").includes("docVisibleWhere"),
);
const backlinksSrc = readFileSync("src/lib/documents/backlinks.ts", "utf8");
check(
  "反链来源过滤草稿（阅读页与 MCP 同一口径）",
  backlinksSrc.includes("inbox: false") &&
    backlinksSrc.includes('docKind: { not: "index" }') &&
    readFileSync("src/components/docs/Backlinks.tsx", "utf8").includes("loadBacklinks"),
);
check("not_found 统一口径（不泄露存在性）", toolsSrc.includes('outcome: "not_found"'));

/* ── 3b. 派生口径单一（P1 读工具复用既有 lib） ───────────── */

check("get_context 复用 buildContextPack（不另写组包）", toolsSrc.includes("buildContextPack"));
check("get_related 复用 findRelatedDocHits（与 Agent 工具面一致）", toolsSrc.includes("findRelatedDocHits"));
check("get_topic 复用 loadTopicCard（内部走 buildTopicIndex）", toolsSrc.includes("loadTopicCard"));
const loadSrc = readFileSync("src/lib/wiki/load.ts", "utf8");
check(
  "get_topic 派生与 Wiki 首页同源，且入口/来源都排除草稿",
  loadSrc.includes("buildTopicIndex") &&
    loadSrc.includes('docKind: TOPIC_DOC_KIND, inbox: false') &&
    loadSrc.includes("if (row.inbox) continue;"),
);

/* ── 4. stdout 纯净 + 脚本接线（静态扫描） ────────────────── */

const scriptSrc = readFileSync("scripts/mcp-server.ts", "utf8");
check("工具层无 console.log 调用", !/console\.log\(/.test(toolsSrc));
check("脚本无 console.log 调用（重定向赋值除外）", !/console\.log\(/.test(scriptSrc));
check("脚本把 console.log 兜底重定向到 stderr", scriptSrc.includes("console.log ="));
check("日志 sink 装到 stderr", scriptSrc.includes("process.stderr.write"));
check("身份 fail fast：LOOM_MCP_USER 缺失/查无此人 → exit(1)", scriptSrc.includes("LOOM_MCP_USER") && (scriptSrc.match(/process\.exit\(1\)/g) ?? []).length >= 2);
check("env 加载先于应用模块 import（动态 import）", scriptSrc.indexOf("loadEnvFile") < scriptSrc.indexOf('await import("../src/lib/db")'));
check("身份绑定打 mcp.start 事件", scriptSrc.includes('"mcp.start"'));
check("package.json 有 mcp:server 入口", readFileSync("package.json", "utf8").includes('"mcp:server"'));
check(
  "stdio 壳复用 lib/mcp/server.ts（工具注册只有一份）",
  scriptSrc.includes("buildMcpServer") && !scriptSrc.includes("registerTool"),
);
check("每个工具 def 带 shape（registerTool 的 inputSchema 形状）", MCP_TOOLS.every((t) => typeof t.shape === "object"));

/* ── 5. P2：HTTP 传输 / 令牌 / REST 上下文（静态扫描） ─────── */

const serverSrc = readFileSync("src/lib/mcp/server.ts", "utf8");
check(
  "共用 server 构建：outputSchema / annotations / instructions / structuredContent",
  serverSrc.includes("outputSchema") &&
    serverSrc.includes("annotations") &&
    serverSrc.includes("instructions: MCP_INSTRUCTIONS") &&
    serverSrc.includes("structuredContent"),
);
check("工具调用打 mcp.tool 事件（含耗时）", serverSrc.includes('"mcp.tool"') && serverSrc.includes("ms:"));
check(
  "写工具默认关（LOOM_MCP_WRITE=1 才注册）",
  serverSrc.includes("mcpWriteEnabled") &&
    readFileSync("src/lib/mcp/write-tools.ts", "utf8").includes('process.env[MCP_WRITE_ENV] === "1"'),
);

const httpSrc = readFileSync("src/app/api/mcp/route.ts", "utf8");
check(
  "HTTP 传输无状态 + Bearer 鉴权 + 限流",
  httpSrc.includes("sessionIdGenerator: undefined") &&
    httpSrc.includes("requireMcpToken") &&
    httpSrc.includes("requireMcpRateLimit"),
);
check("read 作用域是 HTTP 入口的硬要求", httpSrc.includes('requireMcpToken(req, "read"'));
check("HTTP 侧写工具受令牌 inbox-write 控制", httpSrc.includes("inbox-write"));

const restSrc = readFileSync("src/app/api/external/context/route.ts", "utf8");
check("REST 上下文端点复用 buildContextPack", restSrc.includes("buildContextPack"));
check("REST 端点同样走 Bearer 鉴权", restSrc.includes("requireMcpToken"));

const tokenLibSrc = readFileSync("src/lib/mcp/tokens.ts", "utf8");
check(
  "令牌只存哈希（generate/hash/verify 同源）",
  tokenLibSrc.includes("createHash(\"sha256\")") &&
    tokenLibSrc.includes("tokenHash: hashToken(token)") &&
    !tokenLibSrc.includes("token: token,"),
);
const schemaSrc = readFileSync("prisma/schema.prisma", "utf8");
check(
  "McpToken 表存 tokenHash 而非明文，且支持撤销",
  schemaSrc.includes("model McpToken") &&
    schemaSrc.includes("tokenHash") &&
    !/model McpToken[\s\S]*?\bpassword\b/.test(schemaSrc) &&
    schemaSrc.includes("revokedAt"),
);
check(
  "令牌接口需要登录会话（设置页管理）",
  readFileSync("src/app/api/mcp/tokens/route.ts", "utf8").includes("requireUser") &&
    readFileSync("src/app/api/mcp/tokens/[id]/route.ts", "utf8").includes("requireUser"),
);

/* ── 6. 令牌纯函数与写工具边界 ───────────────────────────── */

const tokenA = generateToken();
const tokenB = generateToken();
check("令牌有固定前缀且足够长", tokenA.startsWith(MCP_TOKEN_PREFIX) && tokenA.length > 40);
check("两次生成不重复", tokenA !== tokenB);
check("哈希稳定且不可逆推（sha256 hex）", hashToken(tokenA) === hashToken(tokenA) && /^[0-9a-f]{64}$/.test(hashToken(tokenA)) && hashToken(tokenA) !== tokenA);
check("展示前缀不泄露完整令牌", tokenPrefix(tokenA).startsWith(MCP_TOKEN_PREFIX) && tokenPrefix(tokenA).length < tokenA.length);

const scopes = normalizeScopes(["inbox-write", "inbox-write", "admin"]);
check("作用域：read 必在、非法值被丢弃、去重", scopes.includes("read") && scopes.includes("inbox-write") && scopes.length === 2 && !scopes.includes("admin" as McpScope));
check("作用域可以序列化回读", parseScopes(scopes.join(" ")).sort().join(",") === "inbox-write,read");

check(
  "URL 幂等键稳定且区分不同来源",
  ingestExternalId({ sourceUrl: "https://a.test/x" }) ===
    ingestExternalId({ sourceUrl: " https://a.test/x " }) &&
    ingestExternalId({ sourceUrl: "https://a.test/x" }) !==
      ingestExternalId({ sourceUrl: "https://a.test/y" }),
);
check(
  "写工具复用共享入库内核（MCP 不再有第二套建稿实现）",
  readFileSync("src/lib/mcp/write-tools.ts", "utf8").includes("ingestInboxContent"),
);
check("写工具只有一个且默认不可读语义", MCP_WRITE_TOOLS.length === 1 && MCP_WRITE_TOOLS[0].name === "save_to_inbox" && MCP_WRITE_TOOLS[0].annotations.readOnlyHint === false);
check("只读工具层不包含写工具（默认出口为零写入）", !toolsSrc.includes("save_to_inbox"));

const prevWriteEnv = process.env[MCP_WRITE_ENV];
delete process.env[MCP_WRITE_ENV];
check("写工具默认关闭（env 未设）", !mcpWriteEnabled() && !mcpToolDefs({ allowWrite: true }).some((t) => t.name === "save_to_inbox"));
process.env[MCP_WRITE_ENV] = "1";
check("env=1 且允许时才注册写工具", mcpWriteEnabled() && mcpToolDefs({ allowWrite: true }).some((t) => t.name === "save_to_inbox"));
check("HTTP 未授予 inbox-write 时仍不注册写工具", !mcpToolDefs({ allowWrite: false }).some((t) => t.name === "save_to_inbox"));
if (prevWriteEnv === undefined) delete process.env[MCP_WRITE_ENV];
else process.env[MCP_WRITE_ENV] = prevWriteEnv;