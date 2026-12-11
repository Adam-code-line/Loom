import { createHash, randomBytes } from "node:crypto";

import { prisma } from "@/lib/db";

/**
 * MCP 个人访问令牌（docs/05-对话与Agent/外部使用与集成优化方案.md §3.3.2）。
 *
 * 三条硬规矩：
 *   1. 库里只存 sha256 哈希，明文只在创建响应里出现一次；
 *   2. 作用域最小化：read 默认必有，inbox-write 只能显式授予；
 *   3. 撤销是软删（revokedAt），保留审计线索，不物理删除。
 */

export const MCP_TOKEN_PREFIX = "loom_mcp_";
export const MCP_SCOPES = ["read", "inbox-write"] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export interface McpTokenRecord {
  id: string;
  userId: string;
  name: string;
  prefix: string;
  scopes: McpScope[];
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

/** 令牌哈希（存库与校验用同一函数）。 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** 生成新令牌：固定前缀 + 32 字节随机数（base64url，约 43 字符）。 */
export function generateToken(): string {
  return `${MCP_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

/** 设置页展示用的短前缀（够辨认，不足以还原明文）。 */
export function tokenPrefix(token: string): string {
  return token.slice(0, MCP_TOKEN_PREFIX.length + 6);
}

/** 作用域归一：去重、只认合法值、read 永远补上。 */
export function normalizeScopes(raw: unknown): McpScope[] {
  const input = Array.isArray(raw) ? raw : [];
  const set = new Set<McpScope>(["read"]);
  for (const item of input) {
    if (typeof item === "string" && (MCP_SCOPES as readonly string[]).includes(item)) {
      set.add(item as McpScope);
    }
  }
  return [...set];
}

export function parseScopes(raw: string): McpScope[] {
  const set = new Set<McpScope>();
  for (const item of raw.split(/\s+/)) {
    if ((MCP_SCOPES as readonly string[]).includes(item)) set.add(item as McpScope);
  }
  return [...set];
}

export function hasScope(scopes: readonly string[], scope: McpScope): boolean {
  return scopes.includes(scope);
}

function toRecord(row: {
  id: string;
  userId: string;
  name: string;
  tokenPrefix: string;
  scopes: string;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}): McpTokenRecord {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    prefix: row.tokenPrefix,
    scopes: parseScopes(row.scopes),
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

/** 创建令牌；返回的 token 仅此一次可见。 */
export async function createMcpToken(
  userId: string,
  name: string,
  scopesRaw: unknown,
): Promise<{ token: string; record: McpTokenRecord }> {
  const token = generateToken();
  const row = await prisma.mcpToken.create({
    data: {
      userId,
      name,
      tokenHash: hashToken(token),
      tokenPrefix: tokenPrefix(token),
      scopes: normalizeScopes(scopesRaw).join(" "),
    },
  });
  return { token, record: toRecord(row) };
}

/**
 * 校验 Bearer 令牌。
 * @returns 有效令牌的归属与作用域；无效/已撤销返回 null。
 */
export async function verifyMcpToken(
  token: string,
): Promise<{ id: string; userId: string; scopes: McpScope[] } | null> {
  if (!token.startsWith(MCP_TOKEN_PREFIX)) return null;
  const row = await prisma.mcpToken.findUnique({
    where: { tokenHash: hashToken(token) },
    select: { id: true, userId: true, scopes: true, revokedAt: true },
  });
  if (!row || row.revokedAt) return null;
  // 最后使用时间只做展示，失败不影响鉴权（updateMany 不会因行消失而抛错）。
  await prisma.mcpToken.updateMany({
    where: { id: row.id },
    data: { lastUsedAt: new Date() },
  });
  return { id: row.id, userId: row.userId, scopes: parseScopes(row.scopes) };
}

export async function listMcpTokens(userId: string): Promise<McpTokenRecord[]> {
  const rows = await prisma.mcpToken.findMany({
    where: { userId, revokedAt: null },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      userId: true,
      name: true,
      tokenPrefix: true,
      scopes: true,
      lastUsedAt: true,
      revokedAt: true,
      createdAt: true,
    },
  });
  return rows.map(toRecord);
}

/** 撤销只允许操作自己的令牌；返回是否真的撤销了一行。 */
export async function revokeMcpToken(userId: string, id: string): Promise<boolean> {
  const result = await prisma.mcpToken.updateMany({
    where: { id, userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count > 0;
}
