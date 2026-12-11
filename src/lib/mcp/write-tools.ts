import { z } from "zod";

import { ingestInboxContent, IngestError } from "@/lib/inbox/ingest";
import type { McpToolDef, McpToolOutput } from "@/lib/mcp/tools";
import { IMPORT_FILE_MAX } from "@/lib/wiki/import-md";

/**
 * MCP 写工具（docs/05-对话与Agent/外部使用与集成优化方案.md §3.3.1）。
 *
 * 与 tools.ts 分文件存放：只读出口是硬不变量，`verify/mcp-server.test.ts`
 * 会扫描 tools.ts 确认零写库调用；写能力单独成文件，默认不注册，
 * 只有 `LOOM_MCP_WRITE=1` 且令牌带 `inbox-write` 作用域时才出现。
 *
 * 写入规则只有一条：**只能新建 Inbox 草稿**。不能改已发布文档、不能转正、
 * 不能删除——外部内容先签收，再谈论它是否可信。
 *
 * 落库细节（幂等键、快照、双链、审计）统一走 `lib/inbox/ingest.ts`，
 * 与 REST / 扩展 / 邮件入口共用同一份实现。
 */

export const MCP_WRITE_ENV = "LOOM_MCP_WRITE";

/** 写工具是否启用（默认关；显式 1 才开）。 */
export function mcpWriteEnabled(): boolean {
  return process.env[MCP_WRITE_ENV] === "1";
}

function ok(data: Record<string, unknown>): McpToolOutput {
  return { outcome: "ok", text: JSON.stringify(data), data };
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

  try {
    const result = await ingestInboxContent(userId, {
      content,
      title: args.title,
      sourceUrl: args.sourceUrl,
      sourceType: "mcp",
      tags: args.tags,
    });
    return ok({ ...result });
  } catch (e) {
    if (e instanceof IngestError) {
      return { outcome: "error", text: e.message };
    }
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
