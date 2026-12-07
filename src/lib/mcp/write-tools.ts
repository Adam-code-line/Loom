import { createHash } from "node:crypto";

import { z } from "zod";

import { docWriteData } from "@/lib/db-mappers";
import { prisma } from "@/lib/db";
import { snapshotDocument } from "@/lib/documents/revisions";
import { createDoc } from "@/lib/documents/types";
import type { McpToolDef, McpToolOutput } from "@/lib/mcp/tools";
import { logEvent } from "@/lib/observability";
import { IMPORT_FILE_MAX } from "@/lib/wiki/import-md";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";

/**
 * MCP 写工具（docs/外部使用与集成优化方案.md §3.3.1）。
 *
 * 与 tools.ts 分文件存放：只读出口是硬不变量，`verify/mcp-server.test.ts`
 * 会扫描 tools.ts 确认零写库调用；写能力单独成文件，默认不注册，
 * 只有 `LOOM_MCP_WRITE=1` 且令牌带 `inbox-write` 作用域时才出现。
 *
 * 写入规则只有一条：**只能新建 Inbox 草稿**。不能改已发布文档、不能转正、
 * 不能删除——外部内容先签收，再谈论它是否可信。
 */

export const MCP_WRITE_ENV = "LOOM_MCP_WRITE";

/** 写工具是否启用（默认关；显式 1 才开）。 */
export function mcpWriteEnabled(): boolean {
  return process.env[MCP_WRITE_ENV] === "1";
}

function ok(data: Record<string, unknown>): McpToolOutput {
  return { outcome: "ok", text: JSON.stringify(data), data };
}

/** 规范化 URL → 幂等键：同一 URL 只进一次草稿。 */
export function externalIdForUrl(url: string): string {
  return `mcp:${createHash("sha256").update(url.trim()).digest("hex").slice(0, 32)}`;
}

/** 标题回退：正文第一个非空行，去掉 heading/列表前缀。 */
export function titleFromContent(content: string, fallback = "MCP 草稿"): string {
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const plain = trimmed.replace(/^#{1,6}\s+/, "").replace(/^[-*+]\s+/, "").trim();
    if (plain) return plain.slice(0, 40);
  }
  return fallback;
}

const saveToInboxShape = {
  content: z.string().min(1).max(IMPORT_FILE_MAX).describe("要存入收件箱的 Markdown 正文"),
  title: z.string().trim().min(1).max(60).optional().describe("标题（缺省取正文首行）"),
  sourceUrl: z.string().url().max(2000).optional().describe("来源 URL（有值时作为幂等键）"),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]).describe("标签（小写短词）"),
};
const saveToInboxSchema = z.object(saveToInboxShape);

const saveToInboxOutputShape = {
  docId: z.string(),
  title: z.string(),
  duplicated: z.boolean(),
};

async function saveToInbox(userId: string, raw: unknown): Promise<McpToolOutput> {
  const args = saveToInboxSchema.parse(raw);
  const content = args.content.trim();
  if (!content) {
    return { outcome: "error", text: "content 不能为空（去掉首尾空白后没有内容）。" };
  }
  const externalId = args.sourceUrl ? externalIdForUrl(args.sourceUrl) : undefined;

  try {
    // 幂等：有来源 URL 时，同用户同一 URL 只建一份草稿。
    if (externalId) {
      const existing = await prisma.document.findFirst({
        where: { ownerId: userId, externalId },
        select: { id: true, title: true },
      });
      if (existing) {
        logEvent("mcp.write", { outcome: "duplicate", docId: existing.id });
        return ok({ docId: existing.id, title: existing.title, duplicated: true });
      }
    }

    const doc = createDoc({
      title: args.title ?? titleFromContent(content),
      content,
      inbox: true,
      tags: args.tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean),
      sourceType: "mcp",
      sourceUrl: args.sourceUrl,
      externalId,
      fetchedAt: Date.now(),
    });
    const row = await prisma.document.create({ data: { ...docWriteData(doc), ownerId: userId } });
    await snapshotDocument(row.id, "MCP 收件", userId);
    await syncDocumentLinks(row.id, userId, doc.content);
    logEvent("mcp.write", { outcome: "ok", docId: row.id });
    return ok({ docId: row.id, title: row.title, duplicated: false });
  } catch (e) {
    logEvent("mcp.write", {
      outcome: "error",
      reason: (e as Error).message.slice(0, 160),
    });
    throw e;
  }
}

/** 写工具清单（默认不注册；由 buildMcpServer 按开关与作用域决定）。 */
export const MCP_WRITE_TOOLS: McpToolDef[] = [
  {
    name: "save_to_inbox",
    description:
      "把一段结论/剪藏存进用户的 Inbox 草稿（不会改已有文档，也不会自动发布）。" +
      "有 sourceUrl 时同一 URL 幂等，重复调用返回 duplicated=true。" +
      "写入前请确认内容确实是用户想留存的资料，不要批量灌入。",
    shape: saveToInboxShape,
    schema: saveToInboxSchema,
    outputShape: saveToInboxOutputShape,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    execute: saveToInbox,
  },
];
