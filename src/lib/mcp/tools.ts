import { z } from "zod";

import { MAX_READ_CHARS, outlineOf } from "@/lib/agent/tools";
import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { stripInlineImages } from "@/lib/documents/images";
import { searchDocumentIds } from "@/lib/documents/search";
import { logEvent } from "@/lib/observability";

/**
 * MCP 只读工具层（docs/MCP服务端方案.md §四）。
 *
 * 与 Agent 工具面同一条分层原则：业务逻辑在这里（可单测），
 * scripts/mcp-server.ts 只是传输壳。三个 handler 全部复用现有 lib，
 * 本文件没有任何 create/update/delete——只读是硬不变量。
 *
 * 身份与权限（方案 §3.1）：
 *   - userId 由脚本从 LOOM_MCP_USER 解析后闭包传入，工具参数里没有身份字段；
 *   - 每次调用 loadVisibility 现查（共享关系会变，不做启动时缓存）；
 *   - 检索走 docVisibleSql（search.ts 内），单篇/列表走 docVisibleWhere；
 *   - inbox 草稿不出站：检索/列表固定 inbox=false，read_doc 对草稿拒绝；
 *   - "无权 = 不存在"：not_found 统一口径，不泄露文档存在性。
 */

/** search_docs 单次条数上限（方案 §4.1）。 */
export const MCP_SEARCH_LIMIT_MAX = 20;
/** list_topics 条数上限（方案 §4.3）。 */
export const MCP_TOPICS_LIMIT = 50;
/** 编译知识的 docKind 名单：与 lib/chat/context-pack.ts 的编译知识层同源。 */
export const COMPILED_DOC_KINDS = ["index", "synthesis"] as const;

export interface McpToolOutput {
  /** not_found / invalid_args 等结构化失败；脚本转成 MCP 的 isError。 */
  outcome: "ok" | "not_found";
  text: string;
}

export interface McpToolDef {
  name: string;
  description: string;
  /** zod raw shape：McpServer.registerTool 的 inputSchema 要这个形状。 */
  shape: z.ZodRawShape;
  /** z.object(shape)：safeParse / JSON Schema 派生 / 回归用。 */
  schema: z.ZodType;
  execute: (userId: string, args: unknown) => Promise<McpToolOutput>;
}

/* ------------------------------ search_docs ------------------------------ */

const searchDocsShape = {
  query: z.string().min(1).max(200).describe("检索词（中文按词切，支持自然语言短语）"),
  limit: z.number().int().min(1).max(MCP_SEARCH_LIMIT_MAX).default(8),
  tag: z.string().max(40).optional().describe("限定标签（小写）"),
};
const searchDocsSchema = z.object(searchDocsShape);

async function searchDocs(userId: string, raw: unknown): Promise<McpToolOutput> {
  const args = searchDocsSchema.parse(raw);
  const visibility = await loadVisibility(userId);
  const result = await searchDocumentIds(
    args.query,
    { visibility, inbox: false, tag: args.tag },
    { skip: 0, take: args.limit, sort: "relevance" },
  );
  const mode = result.chunks && Object.keys(result.chunks).length > 0 ? "hybrid" : "lexical";
  logEvent("mcp.search_mode", { outcome: mode, hits: result.ids.length });
  if (result.ids.length === 0) {
    return {
      outcome: "ok",
      text: JSON.stringify({ mode, total: 0, results: [], note: "没有命中文档。如实说明，不要编造。" }),
    };
  }
  const rows = await prisma.document.findMany({
    where: { id: { in: result.ids } },
    select: { id: true, title: true, summary: true, docKind: true, updatedAt: true },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const results = result.ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row) return [];
    const snippets = (result.chunks?.[id] ?? []).map((c) => c.text);
    return [{
      docId: row.id,
      title: row.title,
      summary: row.summary || null,
      docKind: row.docKind,
      updatedAt: row.updatedAt.toISOString().slice(0, 10),
      ...(snippets.length > 0 ? { snippets } : {}),
    }];
  });
  return { outcome: "ok", text: JSON.stringify({ mode, total: result.total, results }) };
}

/* ------------------------------ read_doc ------------------------------ */

const readDocShape = {
  docId: z.string().min(1).max(64),
  mode: z.enum(["outline", "full"]).default("outline")
    .describe("outline 只看标题结构（省 token）；full 读正文（超长截断）"),
};
const readDocSchema = z.object(readDocShape);

async function readDoc(userId: string, raw: unknown): Promise<McpToolOutput> {
  const args = readDocSchema.parse(raw);
  const visibility = await loadVisibility(userId);
  const doc = await prisma.document.findFirst({
    where: { AND: [{ id: args.docId }, docVisibleWhere(visibility, "view")] },
    select: {
      id: true, title: true, content: true, inbox: true,
      docKind: true, updatedAt: true,
    },
  });
  // 草稿不出站（方案 §3.1-4）：与"不存在/无权"同一口径，不泄露存在性。
  if (!doc || doc.inbox) {
    return { outcome: "not_found", text: `文档不存在或不可见：docId=${args.docId}` };
  }
  const plain = stripInlineImages(doc.content);
  const head = {
    docId: doc.id,
    title: doc.title,
    docKind: doc.docKind,
    updatedAt: doc.updatedAt.toISOString().slice(0, 10),
    mode: args.mode,
  };
  if (args.mode === "outline") {
    return { outcome: "ok", text: JSON.stringify({ ...head, outline: outlineOf(plain) }) };
  }
  const body = plain.slice(0, MAX_READ_CHARS);
  const remaining = plain.length - body.length;

  // 反链（仿 Backlinks.tsx 两步查）：resolved 行 + 来源文档过可见性。
  const links = await prisma.documentLink.findMany({
    where: { targetId: doc.id },
    select: { sourceId: true },
    take: 100,
  });
  const backlinkRows = links.length
    ? await prisma.document.findMany({
        where: { id: { in: links.map((l) => l.sourceId) }, ...docVisibleWhere(visibility) },
        orderBy: { updatedAt: "desc" },
        take: 50,
        select: { id: true, title: true },
      })
    : [];

  return {
    outcome: "ok",
    text: JSON.stringify({
      ...head,
      content: body,
      ...(remaining > 0 ? { truncated: true, remaining } : {}),
      backlinks: backlinkRows.map((r) => ({ docId: r.id, title: r.title })),
    }),
  };
}

/* ------------------------------ list_topics ------------------------------ */

const listTopicsShape = {};
const listTopicsSchema = z.object(listTopicsShape);

async function listTopics(userId: string, _raw: unknown): Promise<McpToolOutput> {
  const visibility = await loadVisibility(userId);
  const rows = await prisma.document.findMany({
    where: {
      AND: [
        docVisibleWhere(visibility),
        { inbox: false },
        { docKind: { in: [...COMPILED_DOC_KINDS] } },
      ],
    },
    orderBy: { updatedAt: "desc" },
    take: MCP_TOPICS_LIMIT,
    select: { id: true, title: true, summary: true, docKind: true, updatedAt: true },
  });
  return {
    outcome: "ok",
    text: JSON.stringify({
      topics: rows.map((r) => ({
        docId: r.id,
        title: r.title,
        summary: r.summary || null,
        docKind: r.docKind,
        updatedAt: r.updatedAt.toISOString().slice(0, 10),
      })),
    }),
  };
}

/* ------------------------------ 清单 ------------------------------ */

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: "search_docs",
    description:
      "检索个人智库的长尾知识（词法 + 语义混合），返回标题/摘要/命中片段/docId。" +
      "高频主题优先用 list_topics 读编译好的主题页；看全文用 read_doc。",
    shape: searchDocsShape,
    schema: searchDocsSchema,
    execute: searchDocs,
  },
  {
    name: "read_doc",
    description:
      "读一篇文档。默认 mode=outline 只看标题结构（最省 token），确有需要再 mode=full 拿全文" +
      `（单次最多 ${MAX_READ_CHARS} 字符，超出会注明剩余）。附反链（哪些文档链到了这里）。`,
    shape: readDocShape,
    schema: readDocSchema,
    execute: readDoc,
  },
  {
    name: "list_topics",
    description:
      "列出智库编译好的主题页与索引页（高频知识的入口）。回答领域性问题前先读这里，" +
      "再用 read_doc 取全文；长尾细节才用 search_docs。",
    shape: listTopicsShape,
    schema: listTopicsSchema,
    execute: listTopics,
  },
];