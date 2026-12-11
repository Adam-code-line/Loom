import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { route } from "@/lib/api";
import { requireMcpRateLimit, requireMcpToken } from "@/lib/mcp/auth";
import { buildMcpServer } from "@/lib/mcp/server";

/**
 * /api/mcp —— Streamable HTTP 传输壳（docs/05-对话与Agent/外部使用与集成优化方案.md §3.3.2）。
 *
 * 无状态：每个请求新建 server + transport，不保留 session（`sessionIdGenerator: undefined`）。
 * 工具层与 stdio 完全同一套（lib/mcp/server.ts），这里只负责：
 *   1. Bearer 令牌鉴权（read 必需；inbox-write 决定是否注册写工具）；
 *   2. 令牌 + IP 双维度限流；
 *   3. 交给 MCP 传输层处理协议。
 *
 * 默认不开放公网：部署期显式配置反向代理与 HTTPS 后再对外。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(req: Request): Promise<Response> {
  const principal = await requireMcpToken(req, "read");
  requireMcpRateLimit(req, principal);

  const server = buildMcpServer(principal.userId, {
    allowWrite: principal.scopes.includes("inbox-write"),
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    // 无状态场景用 JSON 响应：客户端不必维持 SSE 流，部署与反代都更简单。
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(req);
}

export const GET = route(handle);
export const POST = route(handle);
export const DELETE = route(handle);
