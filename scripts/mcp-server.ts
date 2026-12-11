/**
 * MCP 服务端传输壳（docs/05-对话与Agent/MCP服务端方案.md §三）。
 *
 *   pnpm mcp:server        （通常由 MCP 客户端按配置拉起，不手动长跑）
 *
 * 三条顺序/通道敏感点：
 * 1. `process.loadEnvFile()` 必须在任何应用模块 import 之前（lib/db.ts
 *    模块求值时读 DATABASE_URL）——所以应用模块走 main() 动态 import，仿 agent-worker。
 * 2. **stdout 只走 JSON-RPC 协议**：日志 sink 装到 stderr，console.log 兜底重定向。
 *    任何一行杂音都会让客户端断连（方案 §3.2）。
 * 3. 身份 fail fast：LOOM_MCP_USER 缺失或查无此人 → 拒绝启动，不静默降级成无身份。
 */

import process from "node:process";

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    /* 缺文件时靠已有环境变量 */
  }
}

async function main(): Promise<void> {
  const { prisma } = await import("../src/lib/db");
  const { installSink, logEvent } = await import("../src/lib/observability");
  const { buildMcpServer, mcpToolDefs } = await import("../src/lib/mcp/server");
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");

  // 日志一律 stderr；console.log 兜底重定向（依赖库往 stdout 打印会断协议）。
  installSink((record) => {
    process.stderr.write(`${JSON.stringify(record)}\n`);
  });
  console.log = (...args: unknown[]) => console.error(...args);

  // ---- 身份绑定（方案 §3.1-1）----
  const email = process.env.LOOM_MCP_USER?.trim();
  if (!email) {
    logEvent("mcp.start", { outcome: "env_missing" });
    console.error("[loom][mcp] 缺少 LOOM_MCP_USER（绑定身份的邮箱），拒绝启动。");
    process.exit(1);
  }
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) {
    logEvent("mcp.start", { outcome: "user_not_found" });
    console.error(`[loom][mcp] LOOM_MCP_USER=${email} 查无此人，拒绝启动。`);
    process.exit(1);
  }
  const userId = user.id;
  logEvent("mcp.start", { outcome: "ok" });

  // 工具注册与日志留痕在 lib/mcp/server.ts（与 HTTP 传输壳共用）；
  // 本机身份即所有者，写工具只受 LOOM_MCP_WRITE 总开关约束。
  const server = buildMcpServer(userId, { allowWrite: true });
  const toolCount = mcpToolDefs({ allowWrite: true }).length;

  await server.connect(new StdioServerTransport());
  console.error(`[loom][mcp] 已启动（stdio，身份=${email}，工具 ${toolCount} 个）。`);

  const shutdown = () => {
    void server.close().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 3_000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

void main().catch((e) => {
  console.error("[loom][mcp] 启动失败：", e);
  process.exitCode = 1;
});