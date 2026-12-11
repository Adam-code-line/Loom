import { clientIp, rateLimit } from "@/lib/rate-limit";
import { HttpError } from "@/lib/session";
import { logEvent } from "@/lib/observability";

import { hasScope, verifyMcpToken, type McpScope } from "./tokens";

/**
 * MCP / 外部 REST 的 Bearer 鉴权（docs/05-对话与Agent/外部使用与集成优化方案.md §3.3.2）。
 *
 * 身份只来自令牌，不读任何请求参数；令牌无效统一 401，
 * 越权（缺少作用域）403——两者都不透露令牌是否存在。
 */

export interface McpPrincipal {
  userId: string;
  tokenId: string;
  scopes: McpScope[];
}

function bearerToken(req: Request): string | null {
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

export async function requireMcpToken(
  req: Request,
  scope: McpScope = "read",
): Promise<McpPrincipal> {
  const token = bearerToken(req);
  if (!token) throw new HttpError(401, "缺少 Bearer 令牌");
  const record = await verifyMcpToken(token);
  if (!record) {
    logEvent("mcp.auth", { outcome: "invalid" });
    throw new HttpError(401, "令牌无效或已撤销");
  }
  if (!hasScope(record.scopes, scope)) {
    logEvent("mcp.auth", { outcome: "forbidden", tokenId: record.id, scope });
    throw new HttpError(403, `令牌缺少 ${scope} 作用域`);
  }
  return { userId: record.userId, tokenId: record.id, scopes: record.scopes };
}

/** 按令牌与 IP 双维度限流：防单客户端拖库，也防同一 IP 的批量换号。 */
export function requireMcpRateLimit(req: Request, principal: McpPrincipal): void {
  const byToken = rateLimit(`mcp:token:${principal.tokenId}`, 120, 60_000);
  const byIp = rateLimit(`mcp:ip:${clientIp(req)}`, 240, 60_000);
  if (!byToken.ok || !byIp.ok) {
    const retryAfter = Math.max(byToken.retryAfter, byIp.retryAfter);
    logEvent("mcp.auth", { outcome: "rate_limited", tokenId: principal.tokenId });
    throw new HttpError(429, `请求过于频繁，请 ${retryAfter} 秒后重试`);
  }
}

/**
 * 写入口限流（docs/05-对话与Agent/外部内容投递入口方案.md §4.2）：
 * 令牌 60 次/分钟、600 次/小时，IP 240 次/分钟。
 *
 * 与读限流分开桶：读得多不该挤占写额度，反之亦然；IP 维度共用，
 * 防的是一个 IP 换着令牌灌 Inbox。
 */
export function requireWriteRateLimit(req: Request, principal: McpPrincipal): void {
  const byMinute = rateLimit(`mcp:write:min:${principal.tokenId}`, 60, 60_000);
  const byHour = rateLimit(`mcp:write:hour:${principal.tokenId}`, 600, 3_600_000);
  const byIp = rateLimit(`mcp:ip:${clientIp(req)}`, 240, 60_000);
  if (!byMinute.ok || !byHour.ok || !byIp.ok) {
    const retryAfter = Math.max(byMinute.retryAfter, byHour.retryAfter, byIp.retryAfter);
    logEvent("mcp.auth", { outcome: "rate_limited", tokenId: principal.tokenId, scope: "inbox-write" });
    throw new HttpError(429, `投递过于频繁，请 ${retryAfter} 秒后重试`);
  }
}
