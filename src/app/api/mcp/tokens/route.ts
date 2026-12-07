import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { createMcpToken, listMcpTokens, type McpTokenRecord } from "@/lib/mcp/tokens";
import { rateLimit } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

/**
 * /api/mcp/tokens —— 个人访问令牌管理（设置页用）。
 *
 * GET  列出未撤销的令牌（只给前缀与作用域，取不回明文）
 * POST { name, scopes? } 创建；响应里的 token 只出现这一次
 *
 * 作用域由 normalizeScopes 兜底：read 永远存在，inbox-write 只能显式申请。
 * 创建限流防刷；数量上限防"令牌当便签用"。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_TOKENS_PER_USER = 20;
const NAME_MAX = 40;

function serialize(record: McpTokenRecord) {
  return {
    id: record.id,
    name: record.name,
    prefix: record.prefix,
    scopes: record.scopes,
    lastUsedAt: record.lastUsedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
  };
}

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const tokens = await listMcpTokens(user.id);
  return Response.json({ tokens: tokens.map(serialize) });
});

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const limited = rateLimit(`mcp:token-create:${user.id}`, 10, 3_600_000);
  if (!limited.ok) {
    return jsonError(`创建过于频繁，请 ${limited.retryAfter} 秒后重试`, 429);
  }

  const body = (await readJson(req)) as Partial<{ name: unknown; scopes: unknown }> | null;
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, NAME_MAX) : "";
  if (!name) return jsonError("请给令牌起个名字", 422);

  const active = await prisma.mcpToken.count({ where: { userId: user.id, revokedAt: null } });
  if (active >= MAX_TOKENS_PER_USER) {
    return jsonError(`最多保留 ${MAX_TOKENS_PER_USER} 个令牌，请先撤销不用的`, 422);
  }

  const { token, record } = await createMcpToken(user.id, name, body?.scopes);
  return Response.json({ token, tokenRecord: serialize(record) }, { status: 201 });
});
